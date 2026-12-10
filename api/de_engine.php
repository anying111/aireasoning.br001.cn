<?php
/**
 * 双败淘汰（胜者组 / 败者组）纯算法库 —— 被 api/tournament.php 引入
 *
 * 不依赖任何 session / 文件 IO，只操作传入的数组，便于独立测试。
 *
 * 数据模型（每场比赛记录匹配以下字段）：
 *   pool : 'W' 胜者组 / 'L' 败者组 / 'F' 总决赛
 *   pr   : 组内阶段序号（胜者组第 pr 轮；败者组第 pr 列；总决赛 pr=1 首战, pr=2 决胜局）
 *   round: 全局阶段序号（按“先后顺序”编号，1 起递增，唯一）
 *   pos  : 该阶段内的对局序号（1 起）
 *   status: pending / confirmed / bye / disputed
 *
 * 关键约定：
 *   - 选手数补齐到 2 的幂 size，缺失位在“胜者组第 1 轮”以“轮空(bye)”自动晋级；
 *   - 每阶段只有一行或多行；全部行出结果后系统自动生成下一阶段（on 双败模式）；
 *   - 胜者组决赛（W, pr=k）负者进入败者组最后一列；败者组冠军进入总决赛；
 *   - 总决赛标准双败：胜者组冠军只需赢一场；败者组冠军需连赢两场（败者组冠军胜首战后
 *     触发“决胜局”，即 bracket reset）。
 */

function de_next_pow2($n) {
    $s = 1;
    while ($s < $n) $s *= 2;
    return $s;
}

/** 阶段标签 */
function de_label($pool, $pr, $k) {
    if ($pool === 'F') return $pr >= 2 ? '总决赛 · 决胜局' : '总决赛';
    if ($pool === 'W') return $pr >= $k ? '胜者组决赛' : '胜者组 · 第 ' . $pr . ' 轮';
    $last = 2 * ($k - 1);
    return $pr >= $last ? '败者组决赛' : '败者组 · 第 ' . $pr . ' 轮';
}

/**
 * 依据真实选手数 n 推算“会真实创建出来”的完整阶段计划。
 * 返回 null 表示无需走双败流程（n<2 由外层处理）。
 * 数组结构：['size'=>size, 'k'=>k, 'phases'=>[ {pool,pr,label,cards} ... ]]
 *   cards：该阶段将来创建出的比赛行数（用于赛程图“未开始”占位 TBD 的渲染）。
 */
function de_plan($n) {
    if ($n < 3) return null;
    $size = de_next_pow2($n);
    $k = (int)log($size, 2);              // 胜者组轮数（size = 2^k）
    $phases = [];

    $w1RealLosers = $n - intdiv($size, 2);   // 胜者组第1轮实际产生负者的对局数（轮空不产生）
    $push = function ($pool, $pr, $cnt) use (&$phases, $k) {
        if ($cnt <= 0) return;
        $cards = intdiv($cnt + 1, 2); // 对局数 + 可能的轮空行
        $phases[] = ['pool' => $pool, 'pr' => $pr, 'label' => de_label($pool, $pr, $k), 'cards' => $cards];
    };

    // 胜者组第 1 轮：卡片数按补齐后的槽位展示（多出空位为轮空）
    $phases[] = ['pool' => 'W', 'pr' => 1, 'label' => de_label('W', 1, $k), 'cards' => intdiv($size, 2)];
    // 败者组第 1 列 = 胜者组第1轮的真实负者
    $push('L', 1, $w1RealLosers);
    $lbSurv = [];
    $lbSurv[1] = $w1RealLosers - intdiv($w1RealLosers, 2); // 该列晋级者 = ceil(entr/2)

    for ($r = 2; $r <= $k; $r++) {
        if ($r >= 3) {
            // 纯列（奇数列）：败者组第 2r-3 列 = 上一列胜者
            $j = 2 * $r - 3;
            $cnt = $lbSurv[$j - 1];
            $push('L', $j, $cnt);
            $lbSurv[$j] = $cnt - intdiv($cnt, 2);
        }
        // 胜者组第 r 轮（槽位恒定 = size / 2^(r-1) 人）
        $push('W', $r, intdiv($size, 1 << ($r - 1)));
        // 合并列（偶数列）：败者组第 2r-2 列 = 上一列晋级者 + 胜者组第 r 轮负者
        $j = 2 * $r - 2;
        $cnt = ($lbSurv[$j - 1] ?? 0) + intdiv($size, 1 << $r);
        $push('L', $j, $cnt);
        $lbSurv[$j] = $cnt - intdiv($cnt, 2);
    }
    // 总决赛
    $push('F', 1, 2);

    return ['size' => $size, 'k' => $k, 'phases' => $phases];
}

/** 某阶段是否已全部出结果 */
function de_phase_done($list, $round) {
    $found = false;
    foreach ($list as $x) {
        if ((int)$x['round'] !== (int)$round) continue;
        $found = true;
        if (!in_array($x['status'], ['confirmed', 'bye'], true)) return false;
    }
    return $found;
}

/** 取某阶段全部胜者 uid（含轮空晋级者），按 pos 升序 */
function de_winners($list, $pool, $pr) {
    $rows = [];
    foreach ($list as $x) {
        if (($x['pool'] ?? '') === $pool && (int)($x['pr'] ?? 0) === (int)$pr
            && in_array($x['status'], ['confirmed', 'bye'], true) && $x['winner'] !== null) {
            $rows[] = $x;
        }
    }
    usort($rows, function ($a, $b) { return (int)$a['pos'] - (int)$b['pos']; });
    $out = [];
    foreach ($rows as $x) $out[] = (int)$x['winner'];
    return $out;
}

/** 取某阶段全部负者 uid（轮空不算负），按 pos 升序 */
function de_losers($list, $pool, $pr) {
    $rows = [];
    foreach ($list as $x) {
        if (($x['pool'] ?? '') === $pool && (int)($x['pr'] ?? 0) === (int)$pr
            && $x['status'] === 'confirmed' && $x['winner'] !== null) {
            $rows[] = $x;
        }
    }
    usort($rows, function ($a, $b) { return (int)$a['pos'] - (int)$b['pos']; });
    $out = [];
    foreach ($rows as $x) {
        $loser = ((int)$x['winner'] === (int)$x['playerA']) ? $x['playerB'] : $x['playerA'];
        if ($loser !== null) $out[] = (int)$loser;
    }
    return $out;
}

/** 计算阶段 ph 的参赛者 uid 列表（按官方顺序），返回 null 表示该阶段非“推导生成” */
function de_entrants($list, $pool, $pr) {
    if ($pool === 'W') {
        if ($pr === 1) return null; // 第 1 轮由抽签直接创建
        return de_winners($list, 'W', $pr - 1);
    }
    if ($pool === 'L') {
        if ($pr === 1) return de_losers($list, 'W', 1);
        if ($pr % 2 === 0) {
            // 合并列：上一败者组列胜者 × 对应胜者组轮次负者，交叉配对
            // （不可让两个败者组胜者互打；相邻两两配对的数组里先各自追加再合并会产生该错误）
            // 负者列表倒序：前半区 L 胜者配后半区 W 负者，避免 W1 对手在 L2 立刻重逢。
            $r = intdiv($pr, 2) + 1;
            $wa = de_winners($list, 'L', $pr - 1);
            $lb = array_reverse(de_losers($list, 'W', $r));
            $ent = [];
            $cnt = max(count($wa), count($lb));
            for ($i = 0; $i < $cnt; $i++) {
                if (isset($wa[$i])) $ent[] = $wa[$i];
                if (isset($lb[$i])) $ent[] = $lb[$i];
            }
            return $ent;
        }
        return de_winners($list, 'L', $pr - 1); // 纯列
    }
    return null; // F 单独构造
}

/** 空行模板（时间戳等由外层补充） */
function de_blank_row($round, $pool, $pr, $pos, $label) {
    return [
        'id' => 0, 'round' => (int)$round, 'pool' => $pool, 'pr' => (int)$pr, 'pos' => (int)$pos,
        'label' => $label, 'playerA' => null, 'playerB' => null, 'status' => 'pending',
        'winner' => null, 'scoreA' => null, 'scoreB' => null, 'reportA' => null, 'reportB' => null,
        'decided' => '', 'note' => '', 'admin' => [], 'time' => '', 'updated' => '',
    ];
}

/**
 * 由参赛者列表生成阶段行：
 * 偶数两两成对 → pending 对局；奇数时最后一人轮空(bye 自动晋级)。
 */
function de_make_rows($ent, $pool, $pr, $round, $label) {
    $rows = [];
    $n = count($ent);
    $pos = 0;
    for ($i = 0; $i < $n; $i += 2) {
        $pos++;
        $a = $ent[$i];
        $b = ($i + 1 < $n) ? $ent[$i + 1] : null;
        $r = de_blank_row($round, $pool, $pr, $pos, $label);
        $r['playerA'] = $a;
        if ($b === null) {
            $r['status'] = 'bye';
            $r['winner'] = $a;
            $r['decided'] = 'bye';
            $r['note'] = '轮空，自动晋级';
        } else {
            $r['playerB'] = $b;
        }
        $rows[] = $r;
    }
    return $rows;
}

/**
 * 轮空签位：把 $byes 个轮空均匀铺在首轮 $slots 个槽位里（返回 [pos => true]，pos 从 1 起）。
 * 目的：避免「轮空全部排在最前面」导致第二轮出现大量「轮空晋级者 vs 轮空晋级者」；
 *       均匀铺开后，第二轮基本都是「轮空晋级者 vs 首轮胜者」，其余槽位才轮到两轮空相遇。
 */
function de_bye_slots($slots, $byes) {
    $set = [];
    $slots = (int)$slots;
    $byes = (int)$byes;
    if ($slots <= 0 || $byes <= 0) return $set;
    if ($byes >= $slots) {
        for ($i = 1; $i <= $slots; $i++) $set[$i] = true;
        return $set;
    }
    $step = $slots / $byes;
    for ($i = 0; $i < $byes; $i++) {
        $p = (int)floor($i * $step) + 1;
        if ($p > $slots) $p = $slots;
        while (isset($set[$p])) { $p = $p % $slots + 1; }
        $set[$p] = true;
    }
    return $set;
}

/** 胜者组第 1 轮（按补齐槽位 + 轮空） */
function de_build_w1($uids, $size, $round, $label) {
    $n = count($uids);
    $byes = $size - $n;
    $pairs = intdiv($size, 2);
    $byeSet = de_bye_slots($pairs, $byes);
    $rows = [];
    $it = 0;
    for ($pos = 1; $pos <= $pairs; $pos++) {
        if (isset($byeSet[$pos])) {
            $a = (int)$uids[$it++];
            $r = de_blank_row($round, 'W', 1, $pos, $label);
            $r['playerA'] = $a;
            $r['status'] = 'bye';
            $r['winner'] = $a;
            $r['decided'] = 'bye';
            $r['note'] = '轮空，自动晋级';
            $rows[] = $r;
        } else {
            $a = (int)$uids[$it++];
            $b = (int)$uids[$it++];
            $r = de_blank_row($round, 'W', 1, $pos, $label);
            $r['playerA'] = $a;
            $r['playerB'] = $b;
            $rows[] = $r;
        }
    }
    return $rows;
}

/** 生成某个后续阶段（W>1 / L / F）的行 */
function de_build_phase($list, $ph, $round, $k) {
    $pool = $ph['pool'];
    $pr = (int)$ph['pr'];
    $label = isset($ph['label']) ? $ph['label'] : de_label($pool, $pr, $k);
    if ($pool === 'F') {
        if ($pr !== 1) return []; // 决胜局仅在总决赛首战胜者为败者组冠军时动态追加
        $wb = de_winners($list, 'W', $k);
        $lb = de_winners($list, 'L', 2 * ($k - 1));
        $a = isset($wb[0]) ? (int)$wb[0] : null;
        $b = isset($lb[0]) ? (int)$lb[0] : null;
        return de_make_rows([$a, $b], 'F', 1, $round, $label);
    }
    $ent = de_entrants($list, $pool, $pr);
    if ($ent === null || !count($ent)) return [];
    return de_make_rows($ent, $pool, $pr, $round, $label);
}

/**
 * 双败自动推进：从当前阶段开始，若当前阶段已全部出结果则依次创建后续阶段，
 * 直到某阶段尚未结束或赛事产生冠军为止。直接修改 $ev / $m（引用），由调用方负责落盘。
 */
function de_advance(&$ev, &$m) {
    $meta = $m['meta'] ?? [];
    $plan = isset($meta['plan']) && is_array($meta['plan']) ? $meta['plan'] : [];
    $k = (int)($meta['k'] ?? 0);
    $list = &$m['list'];
    if (!count($plan) || $k < 1) return;

    while (true) {
        $t = (int)$ev['round'];
        if ($t < 1 || !de_phase_done($list, $t)) break;

        $idx = $t - 1;
        if ($idx >= count($plan)) {
            // 计划用尽且还有未定的单场决赛（理论分支）→ 视为最终局
            $w = null;
            foreach ($list as $x) {
                if ((int)$x['round'] === $t && $x['winner'] !== null) { $w = (int)$x['winner']; break; }
            }
            if ($w !== null) { $ev['champion'] = $w; $ev['stage'] = 'finished'; }
            break;
        }

        $cur = $plan[$idx];
        if ($cur['pool'] === 'F' && (int)$cur['pr'] === 1) {
            // —— 总决赛首战出结果 ——
            $row = null;
            foreach ($list as $x) {
                if ((int)$x['round'] === $t && $x['winner'] !== null) { $row = $x; break; }
            }
            if (!$row) break;
            $A = (int)$row['playerA'];      // 胜者组冠军
            $B = (int)$row['playerB'];      // 败者组冠军
            $W = (int)$row['winner'];
            $lbSideWon = ($B > 0 && $W === $B);
            if (!$lbSideWon) {
                // 胜者组冠军夺冠 → 结束（无败绩者夺冠）
                $ev['champion'] = $W;
                $ev['stage'] = 'finished';
                break;
            }
            if (empty($ev['gfReset'])) {
                // 不启用“重置”：败者组冠军赢一局即夺冠
                $ev['champion'] = $W;
                $ev['stage'] = 'finished';
                break;
            }
            // 标准双败：败者组冠军胜出 → 追加“决胜局”
            $rows = de_make_rows([$W, ($W === $A ? $B : $A)], 'F', 2, $t + 1, '总决赛 · 决胜局');
            $list = array_merge($list, $rows);
            $ev['round'] = $t + 1;
            break;
        }
        if ($cur['pool'] === 'F' && (int)$cur['pr'] >= 2) {
            // 决胜局出结果 → 其胜者为冠军
            $w = null;
            foreach ($list as $x) {
                if ((int)$x['round'] === $t && $x['winner'] !== null) { $w = (int)$x['winner']; break; }
            }
            if ($w !== null) { $ev['champion'] = $w; $ev['stage'] = 'finished'; }
            break;
        }

        // 当前阶段非总决赛：看是否还有后续计划阶段
        if ($t >= count($plan)) {
            // 计划完结（2 人赛等）→ 当前即最终局
            $w = null;
            foreach ($list as $x) {
                if ((int)$x['round'] === $t && $x['winner'] !== null) { $w = (int)$x['winner']; break; }
            }
            if ($w !== null) { $ev['champion'] = $w; $ev['stage'] = 'finished'; }
            break;
        }

        $next = $plan[$t]; // 下一阶段（0 基）
        $rows = de_build_phase($list, $next, $t + 1, $k);
        if (!count($rows)) {
            // 防御：空阶段不应出现；出现则跳过防死循环
            $ev['round'] = $t + 1;
            continue;
        }
        $list = array_merge($list, $rows);
        $ev['round'] = $t + 1;
    }

    /* 分段赛制（format = mixed）：双败阶段的所有行都按「后段赛制」打行级标记
       （BO / 职业数 / Ban），保证后续阶段动态生成时也带对赛制。 */
    if (!empty($m['meta']['staged']) && !empty($m['meta']['staged']['post'])) {
        $post = $m['meta']['staged']['post'];
        foreach ($m['list'] as &$r) {
            if (!is_array($r)) continue;
            $pool = (string)($r['pool'] ?? '');
            if ($pool !== 'W' && $pool !== 'L' && $pool !== 'F') continue;   // 只标双败阶段的行
            if ((int)($r['round'] ?? 0) >= 90) continue;                     // 前段历史行不动
            $r['bo']    = (int)$post['bo'];
            $r['cc']    = (int)$post['cc'];
            $r['mode']  = (string)$post['mode'];
            $r['banOn'] = !empty($post['ban']);
        }
        unset($r);
    }
}
