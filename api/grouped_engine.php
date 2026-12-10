<?php
/**
 * 分组双败引擎 —— format = 'grouped'（被 api/tournament.php 引入）
 *
 * 赛制（首届驴滚滚杯细则）：
 *   1. 报名选手随机分成若干小组（32 人 → A/B/C/D 四组，每组 8 人）；
 *   2. 每组的组内比赛为“小组双败”：
 *        胜者组(W)对局 BO3，败者组(L)对局 BO1（败者组决赛提升为 BO3），
 *        小组决赛(F)为 BO5；
 *      每组最终决出 1 名出线选手（小组决赛一场定胜负，无重置）；
 *   3. 各组并行进行：生成时同时创建各小组首轮对阵，各组独立双败推进，
 *      全部小组出线后进入决赛日；
 *   4. 决赛日：G 名出线者进行“4 人（或 G 人）双败”，阶段对局 BO5，
 *      总决赛 BO7；标准双败：若败者组冠军赢下总决赛，则追加一场“决胜局”。
 *
 * 数据模型沿用 de_engine 的行结构，并增加两个字段：
 *   sec : 赛区标识（A/B/C/D / fin）
 *   bo  : 该场次自己的 BO（分组阶段 W=3 L=1 / 败者组决赛=3 F=5；决赛日 W/L=5 F=7）
 *
 * meta 结构（matches.json）：
 *   meta = {
 *     format:'grouped', size:n, rounds:阶段总数,
 *     hasFinal:bool,                 // 是否有决赛日
 *     sections:[ {id,name,kind:'group'|'final',size,members:[uid...]} ... ],  // kind=final 无 members
 *     phases:[ {sec,pool,pr,label,cards,bo} ... ]  // 全赛区扁平计划（round = 下标+1）
 *   }
 * 说明：小组赛区是“顺序进行”的（A 组打完才开 B 组），决赛日在最后一组结束后开启。
 */

/* ---- 每类对局的 BO（与细则对应；LF = 小组败者组决赛） ---- */
const GE_BO = ['group' => ['W' => 3, 'L' => 1, 'LF' => 3, 'F' => 5],
               'final' => ['W' => 5, 'L' => 5, 'F' => 7]];
const GE_GROUP_NAMES = ['A', 'B', 'C', 'D'];

/** 把选手 uid（已随机洗牌）划分赛区，并生成完整计划（sections + phases）。 */
function ge_build_meta($uids) {
    $n = count($uids);
    $G = 1;
    if ($n > 8) $G = min(4, (int)ceil($n / 8));

    $sections = [];
    $it = 0;
    $base = intdiv($n, $G);
    $rem = $n % $G;
    for ($g = 0; $g < $G; $g++) {
        $cnt = $base + ($g < $rem ? 1 : 0);
        $id = $g < count(GE_GROUP_NAMES) ? GE_GROUP_NAMES[$g] : 'G' . ($g + 1);
        $mem = array_map('intval', array_slice($uids, $it, $cnt));
        $it += $cnt;
        $sections[] = ['id' => $id, 'name' => $id . '组', 'kind' => 'group', 'size' => $cnt, 'members' => $mem];
    }
    $hasFinal = $G > 1;
    if ($hasFinal) $sections[] = ['id' => 'fin', 'name' => '决赛日', 'kind' => 'final', 'size' => $G, 'members' => []];

    $phases = [];
    foreach ($sections as $sec) {
        $secPhases = ge_section_phases($sec);
        foreach ($secPhases as $p) $phases[] = $p;
    }

    return ['sections' => $sections, 'phases' => $phases, 'hasFinal' => $hasFinal, 'size' => $n, 'rounds' => count($phases)];
}

/** 单个赛区的计划阶段 */
function ge_section_phases($sec) {
    $m = (int)$sec['size'];
    $kind = $sec['kind'];
    $pre = $sec['name'] . ' · ';
    if ($m <= 1) return []; // 无对局：该选手自动出线

    if ($kind === 'final') {
        if ($m === 2) return [['sec' => 'fin', 'pool' => 'F', 'pr' => 1, 'label' => '总决赛', 'cards' => 1, 'bo' => GE_BO['final']['F']]];
        $pi = de_plan($m);
        if ($pi === null) return [];
        $out = [];
        foreach ($pi['phases'] as $p) {
            $lab = $p['label']; // 总决赛 → 总决赛；其余保持 胜者组决赛/败者组决赛/第N轮
            $out[] = ['sec' => 'fin', 'pool' => $p['pool'], 'pr' => (int)$p['pr'],
                      'label' => $pre . $lab, 'cards' => (int)$p['cards'],
                      'bo' => $p['pool'] === 'F' ? GE_BO['final']['F'] : GE_BO['final'][$p['pool']]];
        }
        return $out;
    }

    // —— 小组赛区 ——
    $sid = $sec['id'];
    if ($m === 2) {
        return [['sec' => $sid, 'pool' => 'F', 'pr' => 1, 'label' => $pre . '小组决赛', 'cards' => 1, 'bo' => GE_BO['group']['F']]];
    }
    $pi = de_plan($m);
    if ($pi === null) return [];
    $out = [];
    foreach ($pi['phases'] as $p) {
        $lab = $p['pool'] === 'F' ? '小组决赛' : $p['label'];
        $out[] = ['sec' => $sid, 'pool' => $p['pool'], 'pr' => (int)$p['pr'],
                  'label' => $pre . $lab, 'cards' => (int)$p['cards'],
                  'bo' => GE_BO['group'][$p['pool']]];
    }
    // 败者组决赛（败者组最后一列）提升为 BO3
    $lastL = 0;
    foreach ($out as $p) {
        if ($p['pool'] === 'L') $lastL = max($lastL, (int)$p['pr']);
    }
    foreach ($out as &$p) {
        if ($p['pool'] === 'L' && (int)$p['pr'] === $lastL) $p['bo'] = GE_BO['group']['LF'];
    }
    unset($p);
    return $out;
}

/* ---------------- 区内的胜者 / 负者（按 sec 过滤） ---------------- */

function ge_section_def($meta, $secId) {
    foreach ($meta['sections'] as $s) {
        if ($s['id'] === $secId) return $s;
    }
    return null;
}

function ge_sec_phases($meta, $secId) {
    $out = [];
    foreach ($meta['phases'] as $p) {
        if (($p['sec'] ?? '') === $secId) $out[] = $p;
    }
    return $out;
}

/** 区内胜者组轮数 k（无胜者组返回 0） */
function ge_sec_k($meta, $secId) {
    $k = 0;
    foreach ($meta['phases'] as $p) {
        if (($p['sec'] ?? '') === $secId && $p['pool'] === 'W') {
            $k = max($k, (int)$p['pr']);
        }
    }
    return $k;
}

function ge_winners($list, $secId, $pool, $pr) {
    $rows = [];
    foreach ($list as $x) {
        if (($x['sec'] ?? '') !== $secId) continue;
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

function ge_losers($list, $secId, $pool, $pr) {
    $rows = [];
    foreach ($list as $x) {
        if (($x['sec'] ?? '') !== $secId) continue;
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

/** 区内一般阶段参赛者（W>1 / L 列） */
function ge_entrants($list, $secId, $pool, $pr) {
    if ($pool === 'W') {
        if ($pr === 1) return null;
        return ge_winners($list, $secId, 'W', $pr - 1);
    }
    if ($pool === 'L') {
        if ($pr === 1) return ge_losers($list, $secId, 'W', 1);
        if ($pr % 2 === 0) {
            // 合并列：上一败者组列胜者 × 对应胜者组轮次负者，交叉配对（禁止两败者组胜者互打）。
            // 负者列表倒序：前半区 L 胜者配后半区 W 负者，避免 W1 对手在 L2 立刻重逢。
            $r = intdiv($pr, 2) + 1;
            $wa = ge_winners($list, $secId, 'L', $pr - 1);
            $lb = array_reverse(ge_losers($list, $secId, 'W', $r));
            $ent = [];
            $cnt = max(count($wa), count($lb));
            for ($i = 0; $i < $cnt; $i++) {
                if (isset($wa[$i])) $ent[] = $wa[$i];
                if (isset($lb[$i])) $ent[] = $lb[$i];
            }
            return $ent;
        }
        return ge_winners($list, $secId, 'L', $pr - 1);
    }
    return null;
}

/** 某阶段（全局 round）已完成的行中，取第一个有胜者的行 */
function ge_round_row($list, $round) {
    foreach ($list as $x) {
        if ((int)$x['round'] === (int)$round && $x['winner'] !== null) return $x;
    }
    return null;
}

/* ---------------- 旧数据兼容 ---------------- */

/**
 * 规范化旧数据：分组双败「小组败者组决赛」的 BO 统一提升为 3。
 * 直接修改 $m（meta.phases 与已创建的行），有修改返回 true。
 * 供接口读取数据时调用：即使旧数据文件未能被一次性脚本修正，显示与后续创建的场次也一定正确。
 */
function ge_normalize_bo(&$m) {
    $meta = $m['meta'] ?? [];
    if (($meta['format'] ?? '') !== 'grouped') return false;

    $secs = [];
    foreach (($meta['sections'] ?? []) as $s) $secs[$s['id']] = $s;

    /* 每个小组赛区的败者组最后一列 = 败者组决赛 */
    $lastL = [];
    foreach (($meta['phases'] ?? []) as $p) {
        $sid = $p['sec'] ?? '';
        if (isset($secs[$sid]) && ($secs[$sid]['kind'] ?? '') === 'group' && ($p['pool'] ?? '') === 'L') {
            $lastL[$sid] = max($lastL[$sid] ?? 0, (int)$p['pr']);
        }
    }
    if (!$lastL) return false;

    $chg = false;
    foreach (($meta['phases'] ?? []) as &$p) {
        if (($p['pool'] ?? '') === 'L' && isset($lastL[$p['sec']])
            && (int)$p['pr'] === $lastL[$p['sec']] && (int)($p['bo'] ?? 0) !== 3) {
            $p['bo'] = 3;
            $chg = true;
        }
    }
    unset($p);

    foreach (($m['list'] ?? []) as &$r) {
        if (($r['pool'] ?? '') === 'L' && isset($lastL[$r['sec']])
            && (int)($r['pr'] ?? 0) === $lastL[$r['sec']] && (int)($r['bo'] ?? 0) !== 3) {
            $r['bo'] = 3;
            $chg = true;
        }
    }
    unset($r);
    return $chg;
}

/* ---------------- 行构造 ---------------- */

function ge_blank_row($round, $secId, $pool, $pr, $pos, $label, $bo) {
    $r = de_blank_row($round, $pool, $pr, $pos, $label);
    $r['sec'] = $secId;
    $r['bo'] = (int)$bo;
    return $r;
}

/** 偶数成对、奇数末尾轮空（同 de_make_rows，带 sec/bo） */
function ge_make_rows($ent, $secId, $pool, $pr, $round, $label, $bo) {
    $rows = [];
    $n = count($ent);
    $pos = 0;
    for ($i = 0; $i < $n; $i += 2) {
        $pos++;
        $a = $ent[$i];
        $b = ($i + 1 < $n) ? $ent[$i + 1] : null;
        $r = ge_blank_row($round, $secId, $pool, $pr, $pos, $label, $bo);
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

/** 区内首轮（W1 / 仅两名人时的直接 F）：按补齐槽位 + 轮空（同 de_build_w1 语义） */
function ge_build_w1($uids, $size, $secId, $round, $label, $bo) {
    $n = count($uids);
    $byes = $size - $n;
    $pairs = intdiv($size, 2);
    $byeSet = de_bye_slots($pairs, $byes);   // 轮空均匀铺开，避免扎堆
    $rows = [];
    $it = 0;
    for ($pos = 1; $pos <= $pairs; $pos++) {
        if (isset($byeSet[$pos])) {
            $a = (int)$uids[$it++];
            $r = ge_blank_row($round, $secId, 'W', 1, $pos, $label, $bo);
            $r['playerA'] = $a;
            $r['status'] = 'bye';
            $r['winner'] = $a;
            $r['decided'] = 'bye';
            $r['note'] = '轮空，自动晋级';
            $rows[] = $r;
        } else {
            $a = (int)$uids[$it++];
            $b = (int)$uids[$it++];
            $r = ge_blank_row($round, $secId, 'W', 1, $pos, $label, $bo);
            $r['playerA'] = $a;
            $r['playerB'] = $b;
            $rows[] = $r;
        }
    }
    return $rows;
}

/** 各小组的出线选手（按赛区顺序 A、B、C…）；未完全决出时返回 [] */
function ge_qualifiers($meta, $list) {
    $out = [];
    foreach ($meta['sections'] as $sec) {
        if ($sec['kind'] !== 'group') continue;
        $q = null;
        if ((int)$sec['size'] <= 1) {
            $q = isset($sec['members'][0]) ? (int)$sec['members'][0] : null;
        } else {
            foreach ($list as $x) {
                if (($x['sec'] ?? '') === $sec['id'] && $x['pool'] === 'F' && (int)$x['pr'] === 1
                    && in_array($x['status'], ['confirmed', 'bye'], true) && $x['winner'] !== null) {
                    $q = (int)$x['winner'];
                    break;
                }
            }
        }
        if ($q === null) return [];
        $out[] = $q;
    }
    return $out;
}

/** 按全赛事计划给某阶段的行写流水号：id = 计划中该阶段的首个序号 + 组内序号。
 *  目的：让「已创建场次」与「占位来源提示（M?胜者 / M?败者）」使用同一套编号，
 *  否则各组首轮先用掉靠前的号，后续阶段创建时会与计划编号错位、编号不断漂移。
 *  计划中不存在的阶段（如总决赛决胜局）不处理（返回 false，由 assign_new_ids 兜底）。 */
function ge_assign_plan_ids(&$m, $phase, &$rows) {
    $phases = isset($m['meta']['phases']) && is_array($m['meta']['phases']) ? $m['meta']['phases'] : [];
    $sec = (string)($phase['sec'] ?? '');
    $pool = (string)($phase['pool'] ?? '');
    $pr = (int)($phase['pr'] ?? 0);
    $acc = 0;
    $start = -1;
    foreach ($phases as $ph2) {
        if ((string)($ph2['sec'] ?? '') === $sec && (string)($ph2['pool'] ?? '') === $pool
            && (int)($ph2['pr'] ?? 0) === $pr) { $start = $acc; break; }
        $acc += (int)($ph2['cards'] ?? 0);
    }
    if ($start < 0) return false;
    /* 安全保护：目标编号若已被其它场次占用（旧版生成的进行中赛事），放弃计划编号，
       交由 assign_new_ids 自增兜底，绝不产生重复 id、不影响已有成绩 */
    $want = [];
    foreach ($rows as $k => $r) $want[] = $start + $k + 1;
    foreach (($m['list'] ?? []) as $x) {
        $i = (int)($x['id'] ?? 0);
        if ($i > 0 && in_array($i, $want, true)) return false;
    }
    foreach ($rows as $k => &$r) { $r['id'] = $want[$k]; }
    unset($r);
    return true;
}

/**
 * 阶段创建的前置依赖（sec,pool,pr) 列表：全部「已创建且出完结果」才允许创建该阶段。
 * 双败结构通用（分组 / 圆桌的桌内双败同构）：
 *   W pr>1     ← 胜者组上一轮
 *   L1         ← 胜者组第 1 轮（负者）
 *   L 偶数列   ← 败者组上一列 + 胜者组对应轮（合并列）
 *   L 奇数列   ← 败者组上一列（纯列）
 *   F          ← 胜者组决赛 + 败者组决赛（k<1 即 2 人赛区：无前置，成员即定）
 * 有了显式依赖，推进时就不必「严格按计划顺序逐阶段串行」——
 * 胜者组与败者组互不阻塞，避免「一组内某场没出结果拖住全赛区其它场次开赛」。
 */
function ge_phase_deps($meta, $secId, $pool, $pr) {
    $pr = (int)$pr;
    if ($pool === 'W') {
        return $pr > 1 ? [[$secId, 'W', $pr - 1]] : [];
    }
    if ($pool === 'L') {
        if ($pr <= 1) return [[$secId, 'W', 1]];
        if ($pr % 2 === 0) return [[$secId, 'L', $pr - 1], [$secId, 'W', intdiv($pr, 2) + 1]];
        return [[$secId, 'L', $pr - 1]];
    }
    if ($pool === 'F') {
        $k = ge_sec_k($meta, $secId);
        return $k >= 1 ? [[$secId, 'W', $k], [$secId, 'L', 2 * ($k - 1)]] : [];
    }
    return [];
}

/** 创建阶段 phase 的行（读 $m，不改写） */
function ge_phase_rows($m, $round, $phase) {
    $meta = $m['meta'] ?? [];
    $list = $m['list'] ?? [];
    $secId = $phase['sec'];
    $sec = ge_section_def($meta, $secId);
    if (!$sec) return [];
    $pool = $phase['pool'];
    $pr = (int)$phase['pr'];
    $label = $phase['label'] ?? '';
    $bo = (int)($phase['bo'] ?? 3);
    // 自愈：旧数据计划里「小组败者组决赛」可能仍标 BO1，创建行时按规则强制修正
    if ($pool === 'L' && $sec && ($sec['kind'] ?? 'group') === 'group') {
        $lastL = 0;
        foreach ($meta['phases'] as $p) {
            if (($p['sec'] ?? '') === $secId && ($p['pool'] ?? '') === 'L') $lastL = max($lastL, (int)$p['pr']);
        }
        if ($pr === $lastL) $bo = GE_BO['group']['LF'];
    }
    $k = ge_sec_k($meta, $secId);

    if ($pool === 'W' && $pr === 1) {
        $uids = ($sec['kind'] === 'final') ? ge_qualifiers($meta, $list)
                                           : array_map('intval', $sec['members']);
        if (!count($uids)) return [];
        $size = de_next_pow2(max(2, count($uids)));
        return ge_build_w1($uids, $size, $secId, $round, $label, $bo);
    }

    if ($pool === 'F') {
        if ($pr >= 2) return []; // 决胜局由 ge_advance 单独追加
        if ($k < 1) {
            // 无胜者组（组内只有 2 人 / 决赛日 2 人）：直接两名选手对垒
            $uids = ($sec['kind'] === 'final') ? ge_qualifiers($meta, $list)
                                               : array_map('intval', $sec['members']);
            if (count($uids) < 2) return [];
            return ge_make_rows(array_slice($uids, 0, 2), $secId, 'F', 1, $round, $label, $bo);
        }
        $wb = ge_winners($list, $secId, 'W', $k);
        $lb = ge_winners($list, $secId, 'L', 2 * ($k - 1));
        $a = isset($wb[0]) ? (int)$wb[0] : null;
        $b = isset($lb[0]) ? (int)$lb[0] : null;
        return ge_make_rows([$a, $b], $secId, 'F', 1, $round, $label, $bo);
    }

    $ent = ge_entrants($list, $secId, $pool, $pr);
    if ($ent === null || !count($ent)) return [];
    return ge_make_rows($ent, $secId, $pool, $pr, $round, $label, $bo);
}

/**
 * 分组双败自动推进（各组并行）：每个小组的当前阶段全部出结果后，
 * 立即创建该小组的下一阶段；全部小组出线后自动开启决赛日；决赛日分出冠军。
 * 直接修改 $ev / $m（引用），由调用方落盘。
 */
function ge_advance(&$ev, &$m) {
    $meta = $m['meta'] ?? [];
    $phases = isset($meta['phases']) && is_array($meta['phases']) ? $meta['phases'] : [];
    if (!$phases) return;
    $hasFinal = !empty($meta['hasFinal']);
    $list = &$m['list'];
    $changed = false;

    /* 已创建阶段：sec|pool#pr → 该阶段全部行 */
    $rowsByPhase = [];
    foreach ($list as $x) {
        $rowsByPhase[($x['sec'] ?? '') . '|' . ($x['pool'] ?? '') . '#' . (int)($x['pr'] ?? 0)][] = $x;
    }
    $phaseDone = function ($rs) {
        if (!$rs) return false;
        foreach ($rs as $x) {
            if (!in_array($x['status'], ['confirmed', 'bye'], true) || $x['winner'] === null) return false;
        }
        return true;
    };

    /* 逐赛区推进：按「依赖就绪」创建阶段（各组互不等待，组内胜者组 / 败者组也互不阻塞） */
    $now = now_str();
    foreach (($meta['sections'] ?? []) as $sec) {
        $secId = $sec['id'];
        while (true) {
            $progress = false;
            foreach ($phases as $i => $ph) {
                if (($ph['sec'] ?? '') !== $secId) continue;
                $key = $secId . '|' . ($ph['pool'] ?? '') . '#' . (int)($ph['pr'] ?? 0);
                if (isset($rowsByPhase[$key])) continue;         // 已创建（打没打完都不重复创建，也不阻塞其它阶段）
                $ready = true;
                foreach (ge_phase_deps($meta, $secId, $ph['pool'] ?? '', (int)($ph['pr'] ?? 0)) as $dep) {
                    $dk = $dep[0] . '|' . $dep[1] . '#' . $dep[2];
                    if (!isset($rowsByPhase[$dk]) || !$phaseDone($rowsByPhase[$dk])) { $ready = false; break; }
                }
                if (!$ready) continue;                           // 前置未就绪 → 暂不能创建
                $rows = ge_phase_rows($m, $i + 1, $ph);
                if (!count($rows)) continue;                     // 参赛者未定（如决赛日出线者未齐）
                ge_assign_plan_ids($m, $ph, $rows);              // 按全赛事计划写流水号，与占位来源编号一致
                foreach ($rows as &$r) { $r['time'] = $now; $r['updated'] = $now; }
                unset($r);
                $list = array_merge($list, $rows);
                $rowsByPhase[$key] = $rows;
                $changed = true;
                $progress = true;                                // 新阶段可能含轮空（立即完成），继续尝试
            }
            if (!$progress) break;
        }
    }
    /* 当前进行中的阶段（全局顺序里第一个未打完的已创建阶段），用于页面高亮 */
    foreach ($phases as $i => $ph) {
        $key = ($ph['sec'] ?? '') . '|' . ($ph['pool'] ?? '') . '#' . (int)($ph['pr'] ?? 0);
        if (isset($rowsByPhase[$key]) && !$phaseDone($rowsByPhase[$key])) {
            $ev['round'] = $i + 1;
            break;
        }
    }

    /* 单组赛事（人数 ≤ 8，无决赛日）：小组决赛胜者即冠军 */
    if (!$hasFinal) {
        foreach ($list as $x) {
            if (($x['pool'] ?? '') === 'F' && (int)($x['pr'] ?? 0) === 1
                && in_array($x['status'], ['confirmed', 'bye'], true) && $x['winner'] !== null) {
                $ev['champion'] = (int)$x['winner'];
                $ev['stage'] = 'finished';
                break;
            }
        }
        return;
    }

    /* 决赛日总决赛收尾：判定冠军 / 标准双败追加“决胜局” */
    foreach ($phases as $i => $ph) {
        if (($ph['sec'] ?? '') !== 'fin' || ($ph['pool'] ?? '') !== 'F' || (int)($ph['pr'] ?? 0) !== 1) continue;
        $rs = $rowsByPhase['fin|F#1'] ?? [];
        if (!count($rs) || !$phaseDone($rs)) break;   // 总决赛未创建或未打完
        $first = null;
        foreach ($rs as $x) if ($x['winner'] !== null) { $first = $x; break; }
        if (!$first) break;
        $A = (int)$first['playerA'];
        $B = (int)$first['playerB'];
        $W = (int)$first['winner'];
        // 只有真实双败结构（有胜者组/败者组）的总决赛才适用 Bracket Reset；
        // 若决赛日仅有 2 名出线者（无胜败者组），一场 BO7 即分胜负，不加赛。
        $finK = ge_sec_k($meta, 'fin');
        if ($B > 0 && $W === $B && !empty($ev['gfReset']) && $finK > 0) {
            $decider = null;
            foreach ($list as $x) {
                if (($x['sec'] ?? '') === 'fin' && ($x['pool'] ?? '') === 'F' && (int)($x['pr'] ?? 0) === 2) { $decider = $x; break; }
            }
            if (!$decider) {
                // 标准双败：败者组冠军赢下总决赛 → 追加“决胜局”
                $rows = ge_make_rows([$W, ($W === $A ? $B : $A)], 'fin', 'F', 2, count($phases) + 1, '总决赛 · 决胜局', GE_BO['final']['F']);
                $rows[0]['time'] = $rows[0]['updated'] = $now;
                $list = array_merge($list, $rows);
                $ev['round'] = count($phases) + 1;
            } elseif (in_array($decider['status'], ['confirmed', 'bye'], true) && $decider['winner'] !== null) {
                // 决胜局已出结果 → 决胜局胜者即冠军
                $ev['champion'] = (int)$decider['winner'];
                $ev['stage'] = 'finished';
            }
            break;
        }
        $ev['champion'] = $W;
        $ev['stage'] = 'finished';
        break;
    }
}
