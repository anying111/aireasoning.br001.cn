<?php
/**
 * 圆桌赛制引擎 —— format = 'roundtable'（被 api/tournament.php 引入）
 *
 * 完整流程（清风杯「256 报名 → 预选 → 32 强圆桌 → 八强」）：
 *   ① 预选赛段（prelim，可选）：全部报名者打单败，签位按报名人数自动取 2 的幂
 *      （256 人 → 256→128→64→32 共 3 轮），打到只剩 toSize（默认 32）人进入圆桌；
 *      报名不足 toSize 人时本段自动跳过，直接分桌。
 *   ② 圆桌段（table）：打进来的 toSize 人随机分成 T 桌（32 人 → A/B/C/D 四桌、每桌 8 人），
 *      各桌同步开赛；每桌内部为「双败」，桌内全部对局统一使用「圆桌段」赛制
 *      （默认 双职业征服 BO3）。
 *   ③ 每桌出线 2 人：胜者组冠军 = 第 1 出线、败者组冠军 = 第 2 出线
 *      （两人都晋级，桌内决赛自 2026-10 起取消，不再生成 pool=F 的「桌内决赛」场次；
 *        qualify=1 的赛事仍保留桌内决赛，由胜者组冠军与败者组冠军争该桌唯一出线名额）。
 *   ④ 出线赛段（final）：各桌出线者（4 桌×2 人 = 八强）按
 *      「第 i 桌胜者组出线 × 第 i+1 桌败者组出线」交叉配对（避免同桌重逢），
 *      进行单败淘汰，使用「出线赛段」赛制（默认 四职业征服 BO5 + 职业 Ban）。
 *   ⑤ 出线赛段最后一场的胜者即冠军（单败，无决胜局）。
 *
 * 数据模型沿用 grouped 的行结构：
 *   sec : 赛区标识（pre 预选赛段 / A/B/C/D 桌 / fin 出线赛段）
 *   pool: 'W' 胜者组 / 'L' 败者组 / 'F' 桌内决赛；预选与出线赛段用 W1..Wk 表示单败第 1..k 轮
 *   bo  : 该场次自己的 BO（预选段 / 圆桌段 / 出线赛段各不相同）
 *
 * meta 结构（matches.json）与 grouped 一致：
 *   meta = { format:'roundtable', size:n, rounds:阶段总数, hasFinal:bool,
 *            sections:[{id,name,kind:'prelim'|'table'|'final',size,members}], phases:[...],
 *            tableDraft:{A:[uid...],...},     // 分桌草稿：仅后台可见，未发布前不出任何桌内对阵
 *            tableMembers:{A:[uid...],...} }  // 已发布的正式分桌结果（发布后各桌才开赛）
 * 赛事配置 event.json 增加 roundtable 字段：
 *   roundtable = { prelim:{enabled,toSize,rule:{mode,cc,bo,ban}}, tables:4, perTable:8, qualify:2,
 *                  table:{mode,cc,bo,ban}, final:{mode,cc,bo,ban},
 *                  prelimRounds:P, tableRounds:N, finSize:M }  // 后三项由生成对阵时写入，供按阶段取赛制
 */

const RT_TABLE_NAMES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

/* ---------------- 配置 ---------------- */

/** 出线赛段人数对应的称呼（8 → 八强） */
function rt_fin_name($size) {
    $s = (int)$size;
    if ($s <= 2) return '决赛';
    if ($s <= 4) return '四强';
    if ($s <= 8) return '八强';
    if ($s <= 16) return '十六强';
    return '出线赛段';
}

/** 预选赛段某一轮（剩余 $left 人）的轮次名：剩 256 人即「256 进 128」 */
function rt_prelim_round_label($left, $isLast, $toSize) {
    $half = intdiv((int)$left, 2);
    if ($isLast) return $left . ' 进 ' . max(1, (int)$toSize);
    return $left . ' 进 ' . $half;
}

/** 出线赛段某一轮（剩余 $left 人）的轮次名 */
function rt_fin_round_label($left) {
    if ($left <= 2) return '决赛';
    if ($left <= 4) return '半决赛';
    if ($left <= 8) return '八强';
    if ($left <= 16) return '十六强';
    return '第 ' . max(1, (int)log(max(2, (int)$left), 2)) . ' 轮';
}

/** 单段赛制文案：BO3·2职业（＋Ban） */
function rt_rule_text($r) {
    $r = is_array($r) ? $r : [];
    $bo = (int)($r['bo'] ?? 3);
    $cc = max(1, min(6, (int)($r['cc'] ?? 4)));
    $mode = (string)($r['mode'] ?? '');
    $t = 'BO' . $bo;
    if ($mode !== 'free') $t .= '·' . $cc . '职业';
    if (!empty($r['ban'])) $t .= '＋Ban';
    return $t;
}

/** 规范化一段赛制配置 {mode,cc,bo,ban} */
function rt_rule_norm($r, $def) {
    $r = is_array($r) ? $r : [];
    $mode = (string)($r['mode'] ?? '');
    if (!in_array($mode, ['free', 'conquest', 'kof'], true)) $mode = $def['mode'];
    $cc = max(1, min(6, (int)($r['cc'] ?? $def['cc'])));
    $bo = (int)($r['bo'] ?? $def['bo']);
    if (!in_array($bo, [1, 3, 5, 7], true)) $bo = $def['bo'];
    return ['mode' => $mode, 'cc' => $cc, 'bo' => $bo, 'ban' => !empty($r['ban'])];
}

/** 圆桌赛制配置（两段赛制）；未配置的部分继承赛事全局基础赛制 */
function rt_cfg($ev) {
    $gMode = (string)($ev['deckRule'] ?? '');
    if (!in_array($gMode, ['free', 'conquest', 'kof'], true)) $gMode = 'conquest';
    $gCc = max(1, min(6, (int)($ev['deckCount'] ?? 2)));
    $gBo = (int)($ev['bestOf'] ?? 3);
    if (!in_array($gBo, [1, 3, 5, 7], true)) $gBo = 3;
    $defRule = ['mode' => $gMode, 'cc' => $gCc, 'bo' => $gBo, 'ban' => false];

    $c = is_array($ev['roundtable'] ?? null) ? $ev['roundtable'] : [];
    $tables = (int)($c['tables'] ?? 4);
    if ($tables < 1) $tables = 4;
    $perTable = (int)($c['perTable'] ?? 8);
    if ($perTable < 2) $perTable = 8;
    $q = (int)($c['qualify'] ?? 2);
    if ($q !== 1 && $q !== 2) $q = 2;

    $pc = is_array($c['prelim'] ?? null) ? $c['prelim'] : [];
    $toSize = (int)($pc['toSize'] ?? 32);
    if ($toSize < 2) $toSize = 32;
    // 进圆桌的人数不能少于「桌数 × 每桌至少 2 人」，否则分桌无意义
    if ($toSize < $tables * 2) $toSize = $tables * 2;

    return [
        'prelim'   => [
            'enabled' => !empty($pc['enabled']),
            'toSize'  => min(256, $toSize),
            'rule'    => rt_rule_norm($pc['rule'] ?? [], $defRule),
        ],
        'tables'   => min(8, $tables),
        'perTable' => min(16, $perTable),
        'qualify'  => $q,
        'table'    => rt_rule_norm($c['table'] ?? [], $defRule),
        'final'    => rt_rule_norm($c['final'] ?? [], $defRule),
        /* 自动分桌：预选打完、分桌草稿一生成就立即生效（无需主办方后台点「确认发布」）。
           关闭时保持原流程：草稿仅后台可见，预览 / 手调后手动发布。 */
        'autoPublish' => !empty($c['autoPublish']),
    ];
}

/**
 * 圆桌赛按「阶段序号（round）」取该阶段赛制，共三段：
 *   1 .. prelimRounds            → 预选赛段
 *   +1 .. +tableRounds           → 圆桌段
 *   之后                          → 出线赛段
 * （prelimRounds / tableRounds / finSize 在生成对阵时写回 event.json）
 */
function rt_round_config($ev, $round) {
    $cfg = rt_cfg($ev);
    $rt = is_array($ev['roundtable'] ?? null) ? $ev['roundtable'] : [];
    $pBound = (int)($rt['prelimRounds'] ?? 0);
    $tBound = (int)($rt['tableRounds'] ?? 0);
    $r = max(1, (int)$round);
    if ($pBound > 0 && $r <= $pBound) return $cfg['prelim']['rule'];
    if ($tBound > 0) {
        if ($r <= $pBound + $tBound) return $cfg['table'];
        return $cfg['final'];
    }
    if ($pBound > 0) return $cfg['table'];
    /* 无预选、无圆桌段（如八强直接重开的赛事）：所有轮次都按出线赛段赛制 */
    return $cfg['final'];
}

/** 每桌出线人数文案：每桌 2 名（胜者组出线 + 败者组出线） */
function rt_qualify_text($ev) {
    $cfg = rt_cfg($ev);
    return (int)$cfg['qualify'] >= 2 ? '2 名（胜者组出线 + 败者组出线）' : '1 名';
}

/** 赛制简介：预选 BO3·2职业 → 圆桌段 BO3·2职业 · 八强 BO5·4职业＋Ban */
function rt_brief($ev) {
    $cfg = rt_cfg($ev);
    $finSize = (int)($ev['roundtable']['finSize'] ?? 0);
    $fname = $finSize > 0 ? rt_fin_name($finSize) : rt_fin_name($cfg['tables'] * $cfg['qualify']);
    $pre = !empty($cfg['prelim']['enabled'])
        ? '预选 ' . rt_rule_text($cfg['prelim']['rule']) . ' → ' : '';
    return $pre . '圆桌段 ' . rt_rule_text($cfg['table']) . ' · ' . $fname . ' ' . rt_rule_text($cfg['final']);
}

/* ---------------- 计划（sections + phases） ---------------- */

/** 预选赛段签位：不小于报名人数的最小 2 的幂（128 人 → 128 签位，无轮空） */
function rt_prelim_size($n) {
    return de_next_pow2(max(2, (int)$n));
}

/**
 * 预选赛段轮数：从 $size 签位单败打到只剩 $toSize 人。
 * 256 → 32 为 3 轮（256→128→64→32）；128 → 32 为 2 轮；32 → 32 为 0 轮（不打预选）。
 */
function rt_prelim_rounds($size, $toSize) {
    $toSize = max(2, (int)$toSize);
    if ($size <= $toSize) return 0;
    $a = (int)log(max(2, (int)$size), 2);        // 签位 2 的幂指数
    $b = (int)ceil(log($toSize, 2));             // 目标人数向上取到的 2 的幂指数
    return max(0, $a - $b);
}

/** 划分赛区并生成完整阶段计划（预选赛段 → 各桌 → 出线赛段） */
function rt_build_meta($uids, $cfg) {
    $n = count($uids);
    $T = (int)$cfg['tables'];
    if ($T > $n) $T = max(1, $n);
    $T = max(1, min(8, $T));

    /* —— ① 预选赛段：把 n 人打到 toSize 人 —— */
    $prelimOn  = !empty($cfg['prelim']['enabled']);
    $toSize    = max(2, (int)$cfg['prelim']['toSize']);
    $preSize   = rt_prelim_size($n);
    $preRounds = $prelimOn ? rt_prelim_rounds($preSize, $toSize) : 0;
    $tablePool = $preRounds > 0 ? $toSize : $n;   // 进圆桌的人数

    $sections = [];
    if ($preRounds > 0) {
        $sections[] = ['id' => 'pre', 'name' => '预选赛段', 'kind' => 'prelim',
                       'size' => $n, 'bsize' => $preSize, 'toSize' => $toSize,
                       'members' => array_map('intval', $uids)];
    }

    /* —— ② 圆桌：分 T 桌（有预选时 members 留空，待预选出线后填） —— */
    $T2 = ($tablePool < $T) ? max(1, $tablePool) : $T;
    $base = intdiv($tablePool, $T2);
    $rem  = $tablePool % $T2;
    $it = 0;
    for ($g = 0; $g < $T2; $g++) {
        $cnt = $base + ($g < $rem ? 1 : 0);
        $id = RT_TABLE_NAMES[$g] ?? ('T' . ($g + 1));
        $mem = ($preRounds > 0) ? []
             : array_map('intval', array_slice($uids, $it, $cnt));
        $it += $cnt;
        $sections[] = ['id' => $id, 'name' => $id . '桌', 'kind' => 'table',
                       'size' => $cnt, 'members' => $mem];
    }

    /* —— ③ 出线赛段 —— */
    $q = max(1, min(2, (int)$cfg['qualify']));
    $finSize = $T2 * $q;
    $hasFinal = $finSize >= 2;
    if ($hasFinal) {
        $sections[] = ['id' => 'fin', 'name' => rt_fin_name($finSize), 'kind' => 'final',
                       'size' => $finSize, 'members' => []];
    }

    $phases = [];
    $prelimRounds = 0;
    $tableRounds = 0;
    foreach ($sections as $sec) {
        $ps = rt_section_phases($sec, $cfg);
        foreach ($ps as $p) $phases[] = $p;
        $kind = $sec['kind'] ?? '';
        if ($kind === 'prelim') $prelimRounds += count($ps);
        elseif ($kind === 'table') $tableRounds += count($ps);
    }

    return ['sections' => $sections, 'phases' => $phases, 'hasFinal' => $hasFinal,
            'size' => $n, 'rounds' => count($phases),
            'prelimRounds' => $prelimRounds, 'tableRounds' => $tableRounds,
            'finSize' => $finSize, 'preSize' => $preSize, 'toSize' => $toSize];
}

/** 单个赛区的阶段计划 */
function rt_section_phases($sec, $cfg) {
    $m = (int)$sec['size'];
    $kind = $sec['kind'] ?? 'table';
    $pre = $sec['name'] . ' · ';
    if ($m <= 1) return [];   // 不足 2 人：无需对局

    /* —— 预选赛段：纯单败 W1..Wk（打到只剩 toSize 人） —— */
    if ($kind === 'prelim') {
        $bsize = (int)($sec['bsize'] ?? 0);
        $toSize = (int)($sec['toSize'] ?? 32);
        if ($bsize < 2) return [];
        $k = rt_prelim_rounds($bsize, $toSize);
        $out = [];
        for ($pr = 1; $pr <= $k; $pr++) {
            $left = intdiv($bsize, 1 << ($pr - 1));
            $out[] = ['sec' => 'pre', 'pool' => 'W', 'pr' => $pr,
                      'label' => $pre . rt_prelim_round_label($left, $pr === $k, $toSize),
                      'cards' => intdiv($left, 2), 'bo' => (int)$cfg['prelim']['rule']['bo']];
        }
        return $out;
    }

    /* —— 出线赛段：单败淘汰（前 k-1 轮用 W1..W(k-1)，最后一场用 F 决赛） —— */
    if ($kind === 'final') {
        $size = de_next_pow2(max(2, $m));
        $k = (int)log($size, 2);
        $out = [];
        for ($pr = 1; $pr <= $k; $pr++) {
            $left = intdiv($size, 1 << ($pr - 1));
            $isLast = ($pr === $k);
            $lab = $isLast ? '决赛' : rt_fin_round_label($left);
            // 轮次名与赛段名相同时不再重复前缀（避免出现「八强 · 八强」）
            $out[] = ['sec' => 'fin', 'pool' => $isLast ? 'F' : 'W', 'pr' => $isLast ? 1 : $pr,
                      'label' => ($lab === $sec['name']) ? $lab : ($pre . $lab),
                      'cards' => intdiv($left, 2), 'bo' => (int)$cfg['final']['bo']];
        }
        return $out;
    }

    /* —— 圆桌：桌内双败 —— */
    $sid = $sec['id'];
    $q2 = (int)$cfg['qualify'] >= 2;   // 每桌出线 2 人：胜者组冠军、败者组冠军都晋级，无需「桌内决赛」
    if ($m === 2) {
        if ($q2) return [];            // 两人都出线，不打桌内决赛
        return [['sec' => $sid, 'pool' => 'F', 'pr' => 1, 'label' => $pre . '桌内决赛',
                 'cards' => 1, 'bo' => (int)$cfg['table']['bo']]];
    }
    $pi = de_plan($m);
    if ($pi === null) return [];
    $out = [];
    foreach ($pi['phases'] as $p) {
        if ($q2 && $p['pool'] === 'F') continue;   // 桌内决赛取消：出线资格与桌内决赛胜者无关
        $lab = ($p['pool'] === 'F') ? '桌内决赛' : $p['label'];
        $out[] = ['sec' => $sid, 'pool' => $p['pool'], 'pr' => (int)$p['pr'],
                  'label' => $pre . $lab, 'cards' => (int)$p['cards'],
                  'bo' => (int)$cfg['table']['bo']];
    }
    return $out;
}

/* ---------------- 出线 ---------------- */

/**
 * 各桌出线者（供出线赛段首轮使用）；任一桌尚未决出时返回 []。
 * 每桌出线 2 人（qualify ≥ 2）时：胜者组冠军 = 第 1 出线、败者组冠军 = 第 2 出线
 * （桌内决赛已取消，不再依赖桌内决赛结果）；
 * 每桌出线 1 人时仍由「桌内决赛（F）」胜者出线。
 * 排列按「第 i 桌胜者组出线 × 第 i+1 桌败者组出线」交叉，
 * 使出线赛段首轮均为「胜者组出线 vs 败者组出线」且不会同桌重逢。
 */
function rt_qualifiers($meta, $list, $cfg) {
    $q = max(1, min(2, (int)$cfg['qualify']));
    $first = [];    // 各桌第 1 出线（胜者组冠军 / 桌内决赛胜者）
    $second = [];   // 各桌第 2 出线（败者组冠军 / 桌内决赛负者）
    foreach (($meta['sections'] ?? []) as $sec) {
        if (($sec['kind'] ?? '') !== 'table') continue;
        $sid = $sec['id'];
        $a = null;
        $b = null;
        if ((int)$sec['size'] <= 1) {
            $mem = rt_table_members($meta, $sid);
            $a = isset($mem[0]) ? (int)$mem[0] : null;
        } elseif ($q >= 2 && (int)$sec['size'] === 2) {
            $mem = rt_table_members($meta, $sid);       // 两人桌：都出线，无需对局
            if (count($mem) >= 2) { $a = (int)$mem[0]; $b = (int)$mem[1]; }
        } elseif ($q >= 2) {
            // 胜者组冠军 + 败者组冠军双双出线；任一组未打完 → 该桌未决出
            $k = ge_sec_k($meta, $sid);
            $wb = $k >= 1 ? ge_winners($list, $sid, 'W', $k) : [];
            $lb = $k >= 1 ? ge_winners($list, $sid, 'L', 2 * ($k - 1)) : [];
            $a = isset($wb[0]) ? (int)$wb[0] : null;
            $b = isset($lb[0]) ? (int)$lb[0] : null;
            if ($a === null || $b === null) return [];   // 该桌胜者组 / 败者组尚未全部决出
        } else {
            foreach ($list as $x) {
                if (($x['sec'] ?? '') !== $sid) continue;
                if (($x['pool'] ?? '') !== 'F' || (int)($x['pr'] ?? 0) !== 1) continue;
                if (!in_array($x['status'], ['confirmed', 'bye'], true) || $x['winner'] === null) break;
                $w = (int)$x['winner'];
                $l = ((int)$x['playerA'] === $w) ? (int)$x['playerB'] : (int)$x['playerA'];
                $a = $w;
                $b = ($l > 0) ? $l : null;
                break;
            }
        }
        if ($a === null) return [];           // 该桌未决出 → 出线赛段还开不了
        $first[] = $a;
        if ($b !== null) $second[] = $b;
    }
    if (!count($first)) return [];
    if ($q < 2 || !count($second)) return $first;
    if (count($first) !== count($second)) return array_merge($first, $second);   // 人数不齐时直接顺延

    $out = [];
    $lc = count($second);
    for ($i = 0; $i < count($first); $i++) {
        $out[] = $first[$i];
        $out[] = $second[($i + 1) % $lc];
    }
    return $out;
}

/* ---------------- 预选 → 分桌 ---------------- */

/**
 * 预选赛段打完后的晋级者（按签位顺序）；未打完返回 []。
 * 只认「最后阶段的全部行都已出结果」，避免中途先开桌。
 */
function rt_prelim_qualifiers($meta, $list) {
    $pre = null;
    foreach (($meta['sections'] ?? []) as $s) {
        if (($s['kind'] ?? '') === 'prelim') { $pre = $s; break; }
    }
    if (!$pre) return [];
    $k = ge_sec_k($meta, $pre['id']);
    if ($k < 1) return [];
    $w = ge_winners($list, $pre['id'], 'W', $k);
    $need = (int)($pre['toSize'] ?? 0);
    if ($need > 0 && count($w) < $need) return [];   // 还没打完
    return $w;
}

/* ---------------- 分桌排阵：草稿（tableDraft）→ 发布（tableMembers） ----------------
 * 为什么分两段：分桌是随机洗牌 + 同战队规避的结果，直接发布会让「排阵」在选手毫无预告时
 * 立刻公开、且没有调整余地。改为：先落一份草稿（仅后台可见），主办方预览、可手动交换，
 * 点「确认发布」才写入 tableMembers 并让各桌正式开赛。
 * 兼容：没有草稿机制前生成的对阵（tableMembers 已固定、sections 自带 members）照常可用。
 */

/** 圆桌段（kind = table）的赛区列表 */
function rt_table_sections($meta) {
    $out = [];
    foreach (($meta['sections'] ?? []) as $s) {
        if (($s['kind'] ?? '') === 'table') $out[] = $s;
    }
    return $out;
}

/** 按各桌 size 顺序切块（保证每桌人数与赛区一致；多出的人补进最后一桌，不丢人） */
function rt_split_tables($uids, $tables) {
    $uids = array_values(array_map('intval', $uids));
    $tm = [];
    $it = 0;
    foreach ($tables as $sec) {
        $cnt = (int)$sec['size'];
        $tm[$sec['id']] = array_map('intval', array_slice($uids, $it, $cnt));
        $it += $cnt;
    }
    if ($it < count($uids) && $tables) {
        $last = $tables[count($tables) - 1]['id'];
        $tm[$last] = array_merge($tm[$last], array_map('intval', array_slice($uids, $it)));
    }
    return $tm;
}

/**
 * 参与分桌的选手集合（供草稿校验 / 重新随机取名单）：
 *   · 有预选段：必须等预选打完，取预选晋级者；
 *   · 无预选段：取已发布分桌 / 草稿自身 / 生成时写入的赛区成员。
 * 尚未就绪返回 []。
 */
function rt_draft_source($m) {
    $meta   = $m['meta'] ?? [];
    $tables = rt_table_sections($meta);
    if (!$tables) return [];
    $hasPrelim = false;
    foreach (($meta['sections'] ?? []) as $s) {
        if (($s['kind'] ?? '') === 'prelim') { $hasPrelim = true; break; }
    }
    if ($hasPrelim) {
        $w = rt_prelim_qualifiers($meta, $m['list'] ?? []);
        return count($w) ? array_values(array_map('intval', $w)) : [];
    }
    $src = [];
    $bag = [];
    if (!empty($meta['tableDraft']) && is_array($meta['tableDraft'])) $bag = $meta['tableDraft'];
    elseif (!empty($meta['tableMembers']) && is_array($meta['tableMembers'])) $bag = $meta['tableMembers'];
    foreach ($tables as $s) {
        $mem = isset($bag[$s['id']]) ? (array)$bag[$s['id']] : (array)($s['members'] ?? []);
        foreach ($mem as $u) $src[] = (int)$u;
    }
    return $src;
}

/** 洗牌（同战队规避）+ 切块，得到一份分桌结果 */
function rt_make_draft($uids, $meta, &$stat = null) {
    $uids = clan_shuffle_uids($uids, $stat);
    return rt_split_tables($uids, rt_table_sections($meta));
}

/**
 * 预选赛段打完后自动生成分桌草稿（只做一次，不发布）。
 * 已有草稿或已发布则不动。直接修改 $m（引用）。返回是否新生成。
 */
function rt_ensure_table_draft(&$m, $cfg) {
    $meta = $m['meta'] ?? [];
    if (empty($meta['sections'])) return false;
    if (!empty($meta['tableMembers']) && is_array($meta['tableMembers'])) return false;
    if (!empty($meta['tableDraft']) && is_array($meta['tableDraft'])) return false;
    $src = rt_draft_source($m);
    if (!count($src)) return false;                   // 预选未打完 / 无参赛者 → 还不能分桌
    $m['meta']['tableDraft'] = rt_make_draft($src, $meta);
    return true;
}

/** 某桌的成员：只认「已发布」的 tableMembers；草稿未发布时不出成员（避免各桌提前自动开赛） */
function rt_table_members($meta, $secId) {
    $tm = is_array($meta['tableMembers'] ?? null) ? $meta['tableMembers'] : [];
    if (!empty($tm[$secId]) && is_array($tm[$secId])) return array_map('intval', $tm[$secId]);
    /* 有草稿但尚未发布 → 正式分桌未定，任何桌都还没有成员 */
    if (!empty($meta['tableDraft']) && is_array($meta['tableDraft'])) return [];
    $sec = ge_section_def($meta, $secId);
    return $sec ? array_map('intval', ($sec['members'] ?? [])) : [];
}

/* ---------------- 行构造 ---------------- */

/** 创建阶段 phase 的行（读 $m，不改写） */
function rt_phase_rows($m, $round, $phase, $cfg) {
    $meta = $m['meta'] ?? [];
    $list = $m['list'] ?? [];
    $secId = $phase['sec'];
    $sec = ge_section_def($meta, $secId);
    if (!$sec) return [];
    $pool = $phase['pool'];
    $pr = (int)$phase['pr'];
    $label = $phase['label'] ?? '';
    $bo = (int)($phase['bo'] ?? 3);
    $kind = $sec['kind'] ?? 'table';
    $k = ge_sec_k($meta, $secId);

    if ($pool === 'W' && $pr === 1) {
        if ($kind === 'final') $uids = rt_qualifiers($meta, $list, $cfg);
        elseif ($kind === 'table') $uids = rt_table_members($meta, $secId);
        else $uids = array_map('intval', $sec['members']);   // prelim
        if (!count($uids)) return [];
        // 预选赛段按「签位表」铺满（不足签位的补轮空），其余按人数取最小 2 的幂
        $size = ($kind === 'prelim') ? (int)($sec['bsize'] ?? 0) : 0;
        if ($size < count($uids)) $size = de_next_pow2(max(2, count($uids)));
        return ge_build_w1($uids, $size, $secId, $round, $label, $bo);
    }

    if ($pool === 'F') {
        if ($pr >= 2) return [];
        if ($kind === 'final') {
            // 出线赛段的决赛：由上一轮（W 最后一列）的胜者对垒；若只有一场则直接取各桌出线者
            $src = ($k >= 1) ? ge_winners($list, $secId, 'W', $k) : rt_qualifiers($meta, $list, $cfg);
            $uids = [];
            foreach ($src as $u) { $u = (int)$u; if ($u > 0) $uids[] = $u; }
            if (count($uids) < 2) return [];
            return ge_make_rows(array_slice($uids, 0, 2), $secId, 'F', 1, $round, $label, $bo);
        }
        if ((int)$cfg['qualify'] >= 2) return [];   // 每桌出线 2 人：桌内决赛已取消（防御，计划里不应再出现）
        if ($k < 1) {
            // 无胜者组（桌内仅 2 人）：两人直接会师桌内决赛
            $uids = rt_table_members($meta, $secId);
            if (!count($uids)) $uids = array_map('intval', $sec['members']);
            if (count($uids) < 2) return [];
            return ge_make_rows(array_slice($uids, 0, 2), $secId, 'F', 1, $round, $label, $bo);
        }
        $wb = ge_winners($list, $secId, 'W', $k);
        $lb = ge_winners($list, $secId, 'L', 2 * ($k - 1));
        $a = isset($wb[0]) ? (int)$wb[0] : null;
        $b = isset($lb[0]) ? (int)$lb[0] : null;
        if ($a === null || $b === null) return [];
        return ge_make_rows([$a, $b], $secId, 'F', 1, $round, $label, $bo);
    }

    $ent = ge_entrants($list, $secId, $pool, $pr);
    if ($ent === null || !count($ent)) return [];
    return ge_make_rows($ent, $secId, $pool, $pr, $round, $label, $bo);
}

/**
 * 逐场依赖补行（仅桌内赛区）：后续阶段只要「本场两个 feeder」都已出结果就生成该行，
 * 不再等待同阶段其它场次。W1 / 出线赛段仍走原有整阶段逻辑，改动范围最小。
 * 行号按 meta.phases 的计划编号写入；编号冲突时留 0，由 assign_new_ids 兜底。
 * 直接修改 $m['list']，返回新增行数。
 */
function rt_early_rows(&$m, $phases) {
    $list = &$m['list'];
    $byKey = [];
    $usedIds = [];
    foreach ($list as $x) {
        $k = ($x['sec'] ?? '') . '|' . ($x['pool'] ?? '') . '#' . (int)($x['pr'] ?? 0) . '#' . (int)($x['pos'] ?? 0);
        $byKey[$k] = $x;
        if ((int)($x['id'] ?? 0) > 0) $usedIds[(int)$x['id']] = true;
    }
    /* 每个阶段的首场计划编号 = 之前所有阶段 cards 之和 */
    $starts = [];
    $acc = 0;
    foreach ($phases as $ph) {
        $key = ($ph['sec'] ?? '') . '|' . ($ph['pool'] ?? '') . '#' . (int)($ph['pr'] ?? 0);
        $starts[$key] = $acc;
        $acc += (int)($ph['cards'] ?? 0);
    }
    /* 仅桌内赛区启用逐场生成，预选 / 出线赛段保持原样 */
    $tableSecs = [];
    foreach (($m['meta']['sections'] ?? []) as $sec) {
        if (($sec['kind'] ?? 'table') === 'table') $tableSecs[(string)($sec['id'] ?? '')] = true;
    }
    $done = function ($x) {
        return $x && in_array(($x['status'] ?? ''), ['confirmed', 'bye'], true) && ($x['winner'] ?? null) !== null;
    };
    $get = function ($sec, $pool, $pr, $pos) use ($byKey) {
        return $byKey[$sec . '|' . $pool . '#' . $pr . '#' . $pos] ?? null;
    };
    $loserOf = function ($x) {
        if (!$x || ($x['status'] ?? '') !== 'confirmed' || ($x['winner'] ?? null) === null) return 0;
        $w = (int)$x['winner'];
        $l = ((int)($x['playerA'] ?? 0) === $w) ? (int)($x['playerB'] ?? 0) : (int)($x['playerA'] ?? 0);
        return $l > 0 ? $l : 0;
    };
    /* 胜者组各阶段场次数：败者组合并列倒序配对时按它反查 feeder 的 pos */
    $wCards = [];
    foreach ($phases as $ph) {
        if (($ph['pool'] ?? '') === 'W') {
            $wCards[($ph['sec'] ?? '') . '#' . (int)($ph['pr'] ?? 0)] = (int)($ph['cards'] ?? 0);
        }
    }

    $now = now_str();
    $added = 0;
    foreach ($phases as $i => $ph) {
        $sec = (string)($ph['sec'] ?? '');
        if (!isset($tableSecs[$sec])) continue;
        $pool = (string)($ph['pool'] ?? '');
        $pr = (int)($ph['pr'] ?? 0);
        $cards = (int)($ph['cards'] ?? 0);
        $phaseKey = $sec . '|' . $pool . '#' . $pr;
        $start = (int)($starts[$phaseKey] ?? -1);
        if ($start < 0) continue;
        $label = (string)($ph['label'] ?? '');
        $bo = (int)($ph['bo'] ?? 3);

        if ($pool === 'W' && $pr >= 2) {
            /* 胜者组第 pr 轮第 p 场 ← 上一轮第 2p-1 / 2p 场胜者 */
            for ($p = 1; $p <= $cards; $p++) {
                $k = $phaseKey . '#' . $p;
                if (isset($byKey[$k])) continue;
                $r1 = $get($sec, 'W', $pr - 1, 2 * $p - 1);
                $r2 = $get($sec, 'W', $pr - 1, 2 * $p);
                if (!$done($r1) || !$done($r2)) continue;
                $rows = ge_make_rows([(int)$r1['winner'], (int)$r2['winner']], $sec, 'W', $pr, $i + 1, $label, $bo);
                $want = $start + $p;
                foreach ($rows as &$row) {
                    $row['pos'] = $p;   // ge_make_rows 单场调用会把 pos 重置为 1，必须按计划位置覆盖
                    $row['id'] = isset($usedIds[$want]) ? 0 : $want;
                    $usedIds[$want] = true;
                    $row['time'] = $now;
                    $row['updated'] = $now;
                }
                unset($row);
                $list = array_merge($list, $rows);
                foreach ($rows as $row) $byKey[$row['sec'] . '|' . $row['pool'] . '#' . (int)$row['pr'] . '#' . (int)$row['pos']] = $row;
                $added += count($rows);
            }
        } elseif ($pool === 'L' && $pr >= 2) {
            $r = intdiv($pr, 2) + 1;
            $wc = (int)($wCards[$sec . '#' . $r] ?? $cards);
            for ($p = 1; $p <= $cards; $p++) {
                $k = $phaseKey . '#' . $p;
                if (isset($byKey[$k])) continue;
                if ($pr % 2 === 0) {
                    /* 合并列（负者已倒序）：L(pr-1) 第 p 场胜者 × W(r) 倒数第 p 场负者 */
                    $la = $get($sec, 'L', $pr - 1, $p);
                    $wb = $get($sec, 'W', $r, $wc - $p + 1);
                    if (!$done($la)) continue;
                    $loser = $loserOf($wb);
                    if ($loser <= 0) continue;
                    $a = (int)$la['winner'];
                    $b = $loser;
                } else {
                    /* 纯列：上一败者组列第 2p-1 / 2p 场胜者 */
                    $r1 = $get($sec, 'L', $pr - 1, 2 * $p - 1);
                    $r2 = $get($sec, 'L', $pr - 1, 2 * $p);
                    if (!$done($r1) || !$done($r2)) continue;
                    $a = (int)$r1['winner'];
                    $b = (int)$r2['winner'];
                }
                $rows = ge_make_rows([$a, $b], $sec, 'L', $pr, $i + 1, $label, $bo);
                $want = $start + $p;
                foreach ($rows as &$row) {
                    $row['pos'] = $p;   // ge_make_rows 单场调用会把 pos 重置为 1，必须按计划位置覆盖
                    $row['id'] = isset($usedIds[$want]) ? 0 : $want;
                    $usedIds[$want] = true;
                    $row['time'] = $now;
                    $row['updated'] = $now;
                }
                unset($row);
                $list = array_merge($list, $rows);
                foreach ($rows as $row) $byKey[$row['sec'] . '|' . $row['pool'] . '#' . (int)$row['pr'] . '#' . (int)$row['pos']] = $row;
                $added += count($rows);
            }
        }
    }
    return $added;
}

/**
 * 圆桌赛自动推进：各桌并行（逐场依赖补行见 rt_early_rows），
 * 全部出线后自动开启出线赛段；出线赛段最后一场出结果即判定冠军。
 * 直接修改 $ev / $m（引用），由调用方落盘。
 */
function rt_advance(&$ev, &$m, $cfg) {
    $meta = $m['meta'] ?? [];
    $phases = isset($meta['phases']) && is_array($meta['phases']) ? $meta['phases'] : [];
    if (!$phases) return;
    $list = &$m['list'];
    rt_early_rows($m, $phases);   // 先按逐场依赖补齐已具备条件的场次，再走原推进逻辑

    /* 已创建阶段：sec|pool#pr → 该阶段全部行 */
    $rowsByPhase = [];
    foreach ($list as $x) {
        $rowsByPhase[($x['sec'] ?? '') . '|' . ($x['pool'] ?? '') . '#' . (int)($x['pr'] ?? 0)][] = $x;
    }
    /* 计划场次总数：逐场生成时阶段可能只有部分行，必须全部到齐才算该阶段完成 */
    $phaseCards = [];
    foreach ($phases as $ph) {
        $phaseCards[($ph['sec'] ?? '') . '|' . ($ph['pool'] ?? '') . '#' . (int)($ph['pr'] ?? 0)] = (int)($ph['cards'] ?? 0);
    }
    $phaseDone = function ($rs, $key = '') use ($phaseCards) {
        if (!$rs) return false;
        $need = $key !== '' ? (int)($phaseCards[$key] ?? 0) : 0;
        if ($need > 0 && count($rs) < $need) return false;   // 仍有场次未创建
        foreach ($rs as $x) {
            if (!in_array($x['status'], ['confirmed', 'bye'], true) || $x['winner'] === null) return false;
        }
        return true;
    };

    /* 阶段前置依赖：预选 / 桌内双败按标准双败依赖；出线赛段决赛只依赖出线赛段最后一轮 */
    $depsOf = function ($sec, $ph) use ($meta) {
        $secId = $sec['id'];
        $kind = $sec['kind'] ?? 'table';
        $pool = $ph['pool'] ?? '';
        $pr = (int)($ph['pr'] ?? 0);
        if ($kind === 'final') {
            if ($pool === 'F') {
                $k = ge_sec_k($meta, $secId);
                return $k >= 1 ? [[$secId, 'W', $k]] : [];
            }
            return $pr > 1 ? [[$secId, 'W', $pr - 1]] : [];   // W1 由 rt_qualifiers 内部判定各桌是否出线
        }
        return ge_phase_deps($meta, $secId, $pool, $pr);
    };

    /* 逐赛区推进（预选段先打完，各桌之后互不等待；桌内胜者组 / 败者组也互不阻塞 ——
       只要某阶段的前置全部出完结果就立即创建，不再「严格按计划顺序串行」，
       避免「某一场没出结果拖住同赛区其它已具备开赛条件的场次」） */
    $now = now_str();
    foreach (($meta['sections'] ?? []) as $sec) {
        $secId = $sec['id'];
        rt_ensure_table_draft($m, $cfg);   // 幂等：预选赛段一打完就生成分桌草稿（待主办方发布）
        if (!empty($cfg['autoPublish']) && !empty($m['meta']['tableDraft']) && empty($m['meta']['tableMembers'])) {
            /* 自动分桌：主办方开启「直接分桌」时，草稿一生成即生效，各桌当轮正式开赛 */
            $m['meta']['tableMembers'] = $m['meta']['tableDraft'];
            unset($m['meta']['tableDraft']);
        }
        while (true) {
            $progress = false;
            foreach ($phases as $i => $ph) {
                if (($ph['sec'] ?? '') !== $secId) continue;
                $key = $secId . '|' . ($ph['pool'] ?? '') . '#' . (int)($ph['pr'] ?? 0);
                if (isset($rowsByPhase[$key])) continue;         // 已创建（打没打完都不重复创建，也不阻塞其它阶段）
                $ready = true;
                foreach ($depsOf($sec, $ph) as $dep) {
                    $dk = $dep[0] . '|' . $dep[1] . '#' . $dep[2];
                    if (!isset($rowsByPhase[$dk]) || !$phaseDone($rowsByPhase[$dk], $dk)) { $ready = false; break; }
                }
                if (!$ready) continue;                           // 前置未就绪 → 暂不能创建
                $rows = rt_phase_rows($m, $i + 1, $ph, $cfg);
                if (!count($rows)) continue;                     // 参赛者未定（如出线者未齐）
                ge_assign_plan_ids($m, $ph, $rows);              // 按全赛事计划写流水号，与占位来源编号一致
                foreach ($rows as &$r) { $r['time'] = $now; $r['updated'] = $now; }
                unset($r);
                $list = array_merge($list, $rows);
                $rowsByPhase[$key] = $rows;
                $progress = true;                                // 新阶段可能含轮空（立即完成），继续尝试
            }
            if (!$progress) break;
        }
    }

    /* 当前阶段（页面高亮用）：全局顺序里第一个「已创建但未打完」的阶段。
       各桌并行推进，此值取的是排在最前面的那一桌的进度（与分组赛一致）。 */
    foreach ($phases as $i => $ph) {
        $key = ($ph['sec'] ?? '') . '|' . ($ph['pool'] ?? '') . '#' . (int)($ph['pr'] ?? 0);
        if (isset($rowsByPhase[$key])) {
            if (!$phaseDone($rowsByPhase[$key], $key)) { $ev['round'] = $i + 1; break; }
            continue;
        }
        break;   // 该阶段尚未创建 → 停在已创建的最后一个
    }

    /* 单桌且只出 1 人（无出线赛段）：桌内决赛胜者即冠军 */
    if (empty($meta['hasFinal'])) {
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

    /* 出线赛段最后一场（决赛）出结果 → 冠军 */
    $lastI = -1;
    foreach ($phases as $i => $ph) {
        if (($ph['sec'] ?? '') === 'fin') $lastI = $i;
    }
    if ($lastI < 0) return;
    $lastPh = $phases[$lastI];
    $lastKey = 'fin|' . ($lastPh['pool'] ?? '') . '#' . (int)($lastPh['pr'] ?? 0);
    $rs = $rowsByPhase[$lastKey] ?? [];
    if (!count($rs) || !$phaseDone($rs, $lastKey)) return;
    foreach ($rs as $x) {
        if ($x['winner'] !== null) {
            $ev['champion'] = (int)$x['winner'];
            $ev['stage'] = 'finished';
            break;
        }
    }
}
