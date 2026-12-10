<?php
/**
 * 双战队对抗（阵营战）纯算法库 —— 被 api/team.php 引入
 *
 * 赛事规则（雾都 & 啤酒屋中秋友谊赛）：
 *   1. 【首轮 · 阵营战】64 vs 64，双方全员互相交战，战败即个人淘汰；
 *   2. 【第二轮起 · 单挑】剩余人数较少的一方获得「单挑权」，
 *      可指定对方阵营中的一名对手进行 1v1 对决（每轮不可多人挑选同一人），
 *      未被选中的选手本轮轮空休战；
 *   3. 每轮结束后重新统计双方人数，依旧由人数较少的一方获得单挑权，持续进行，
 *      直到一方全员出局；若截止日双方仍有剩余，则直接结算。
 *
 * 本库只做纯计算（不读文件、不写文件、不依赖 session），方便单独测试。
 *
 * 数据模型（team.json，由 api/team.php 负责读写）：
 *   [
 *     'teams' => [
 *        'A' => ['key'=>'A','name'=>'雾都','members'=>[['mid','uid','name','tag'], ...]],
 *        'B' => ['key'=>'B','name'=>'啤酒屋','members'=>[...]],
 *     ],
 *     'round'      => 0,          // 已完成的轮数；当前轮 = round + 1
 *     'status'     => 'setup',    // setup 未开赛 / active 进行中 / finished 已结束
 *     'finished'   => false,      // 是否已产生结果（一方全员出局 或 主办方结算）
 *     'eliminated' => ['u12'=>true], // 已被淘汰的成员 mid
 *     'matches'    => [
 *        ['id'=>1,'round'=>1,'a'=>'u12','b'=>'u34','status'=>'pending',
 *         'winner'=>null,'scoreA'=>null,'scoreB'=>null,
 *         'reports'=>['A'=>null,'B'=>null],'at'=>'2026-09-25 18:00:00','log'=>[]],
 *     ],
 *     'seq'        => 0,          // 场次自增号
 *   ]
 *
 * 成员 mid（成员唯一标识）规则：已注册账号 'u{uid}'，其余 'n:{去空格名称}'。
 */

/* ==================================================================== */
/* 成员与标识                                                            */
/* ==================================================================== */

/** 归一化名称（去掉所有空白字符，便于比对） */
function te_clean_name($s) {
    return preg_replace('/\s+/u', '', (string)$s);
}

/** 生成成员 mid：优先用 uid，其次用名称 */
function te_make_mid($m) {
    $uid = (int)($m['uid'] ?? 0);
    if ($uid > 0) return 'u' . $uid;
    $name = te_clean_name($m['name'] ?? ($m['tag'] ?? ''));
    return 'n:' . $name;
}

/** 归一化单个成员：保证 mid / uid / name / tag 齐全 */
function te_norm_member($m) {
    $uid  = (int)($m['uid'] ?? 0);
    $tag  = trim((string)($m['tag'] ?? ''));
    $name = trim((string)($m['name'] ?? ''));
    if ($name === '') $name = $tag;
    if ($tag === '')  $tag  = $name;
    $mid = trim((string)($m['mid'] ?? ''));
    if ($mid === '') $mid = te_make_mid(['uid' => $uid, 'name' => $name, 'tag' => $tag]);
    return ['mid' => $mid, 'uid' => $uid, 'name' => $name, 'tag' => $tag];
}

/** 归一化整份 teams：保证 A / B 两队结构一致、成员 mid 唯一 */
function te_norm_teams($teams) {
    $out = [];
    $seen = [];
    foreach (['A', 'B'] as $k) {
        $t = isset($teams[$k]) && is_array($teams[$k]) ? $teams[$k] : [];
        $members = [];
        foreach ((array)($t['members'] ?? []) as $m) {
            if (!is_array($m)) continue;
            $mm = te_norm_member($m);
            if ($mm['mid'] === '' || $mm['mid'] === 'n:') continue;
            if (isset($seen[$mm['mid']])) continue;   // 同一人不能同时属于两队
            $seen[$mm['mid']] = $k;
            $members[] = $mm;
        }
        $logo = trim((string)($t['logo'] ?? ''));
        if ($logo !== '' && !preg_match('#^(https?://|/|img/|images/)#i', $logo)) $logo = '';
        $out[$k] = [
            'key'     => $k,
            'name'    => trim((string)($t['name'] ?? '')) !== '' ? (string)$t['name'] : ($k === 'A' ? 'A 队' : 'B 队'),
            'logo'    => $logo,
            'slogan'  => mb_substr(trim((string)($t['slogan'] ?? '')), 0, 40),
            'members' => $members,
        ];
    }
    return $out;
}

/** 全部成员表：mid => ['mid','uid','name','tag','side'] */
function te_all_members($state) {
    $out = [];
    foreach (['A', 'B'] as $k) {
        foreach ((array)($state['teams'][$k]['members'] ?? []) as $m) {
            $mm = te_norm_member($m);
            $mm['side'] = $k;
            $out[$mm['mid']] = $mm;
        }
    }
    return $out;
}

/** 按 mid 取成员信息（不存在返回 null） */
function te_member($state, $mid) {
    $all = te_all_members($state);
    return isset($all[$mid]) ? $all[$mid] : null;
}

/** 成员展示名（找不到时回显 mid） */
function te_member_name($state, $mid) {
    $m = te_member($state, $mid);
    return $m ? $m['name'] : (string)$mid;
}

/** mid 所属阵营：'A' / 'B' / '' */
function te_side_of($state, $mid) {
    $m = te_member($state, $mid);
    return $m ? $m['side'] : '';
}

/** 阵营展示名 */
function te_side_name($state, $side) {
    return (string)($state['teams'][$side]['name'] ?? $side);
}

function te_other_side($side) {
    return $side === 'A' ? 'B' : 'A';
}

/* ==================================================================== */
/* 存活 / 淘汰 / 单挑权                                                  */
/* ==================================================================== */

/** 淘汰表（mid => true） */
function te_elim_map($state) {
    return (is_array($state['eliminated'] ?? null)) ? $state['eliminated'] : [];
}

function te_is_alive($state, $mid) {
    $e = te_elim_map($state);
    return !isset($e[$mid]);
}

/** 某阵营存活成员 mid 列表（sorted 保持报名顺序） */
function te_alive_mids($state, $side = null) {
    $out = [];
    foreach (['A', 'B'] as $k) {
        if ($side !== null && $k !== $side) continue;
        foreach ((array)($state['teams'][$k]['members'] ?? []) as $m) {
            $mid = te_norm_member($m)['mid'];
            if (te_is_alive($state, $mid)) $out[] = $mid;
        }
    }
    return $out;
}

function te_side_alive_count($state, $side) {
    return count(te_alive_mids($state, $side));
}

/**
 * 单挑权归属：剩余人数较少的一方。
 * 返回 'A' / 'B'；双方人数相等（或有人数为 0）时返回 null（此时走自动配对）。
 */
function te_privileged($state) {
    $a = te_side_alive_count($state, 'A');
    $b = te_side_alive_count($state, 'B');
    if ($a <= 0 || $b <= 0) return null;
    if ($a < $b) return 'A';
    if ($b < $a) return 'B';
    return null;
}

/* ==================================================================== */
/* 轮次                                                                  */
/* ==================================================================== */

/** 当前轮次（1 起） */
function te_current_round($state) {
    return (int)($state['round'] ?? 0) + 1;
}

/** 轮次标题 */
function te_round_label($round) {
    $round = (int)$round;
    if ($round === 1) return '第 1 轮 · 阵营战';
    if ($round === 2) return '第 2 轮 · 单挑赛';
    return '第 ' . $round . ' 轮 · 单挑赛';
}

/** 某轮全部场次 */
function te_round_matches($state, $round) {
    $out = [];
    foreach ((array)($state['matches'] ?? []) as $x) {
        if ((int)($x['round'] ?? 0) === (int)$round) $out[] = $x;
    }
    usort($out, function ($p, $q) { return (int)$p['id'] - (int)$q['id']; });
    return $out;
}

function te_round_exists($state, $round) {
    return count(te_round_matches($state, $round)) > 0;
}

/** 某轮是否已全部出结果（该轮必须已有场次） */
function te_round_complete($state, $round) {
    $ms = te_round_matches($state, $round);
    if (!$ms) return false;
    foreach ($ms as $x) {
        if (($x['status'] ?? '') !== 'confirmed') return false;
    }
    return true;
}

/** 该轮是否还有待打的场次（用于「可推进」判断） */
function te_round_pending_count($state, $round) {
    $n = 0;
    foreach (te_round_matches($state, $round) as $x) {
        if (($x['status'] ?? '') !== 'confirmed') $n++;
    }
    return $n;
}

/**
 * 重算派生状态：推进已完成轮次 + 判定是否结束。
 * 每次改动 matches / eliminated 后都应调用。
 */
function te_recompute(&$state) {
    if (!is_array($state['eliminated'] ?? null)) $state['eliminated'] = [];
    $r = (int)($state['round'] ?? 0);
    while (true) {
        $next = $r + 1;
        if (!te_round_complete($state, $next)) break;
        $r = $next;
        if ($r > 512) break;   // 安全阀
    }
    $state['round'] = $r;

    $a = te_side_alive_count($state, 'A');
    $b = te_side_alive_count($state, 'B');
    if ($a <= 0 || $b <= 0) $state['finished'] = true;

    $status = (string)($state['status'] ?? 'setup');
    if (!empty($state['finished'])) $status = 'finished';
    elseif ($r > 0 && $status === 'setup') $status = 'active';
    $state['status'] = $status;
    return $state;
}

/** 是否已结束（一方全员出局 或 主办方手动结算） */
function te_is_finished($state) {
    if (!empty($state['finished'])) return true;
    return te_side_alive_count($state, 'A') <= 0 || te_side_alive_count($state, 'B') <= 0;
}

/** 胜方阵营（结束后有效；双方都有剩余 = 结算平局 → null） */
function te_winner_side($state) {
    $a = te_side_alive_count($state, 'A');
    $b = te_side_alive_count($state, 'B');
    if ($a > 0 && $b === 0) return 'A';
    if ($b > 0 && $a === 0) return 'B';
    return null;
}

/* ==================================================================== */
/* 配对（对阵）生成                                                       */
/* ==================================================================== */

/** 洗牌（seed>0 时结果可复现，便于复盘 / 测试） */
function te_shuffle($arr, $seed = 0) {
    $arr = array_values($arr);
    $n = count($arr);
    if ($seed > 0) mt_srand((int)$seed);
    for ($i = $n - 1; $i > 0; $i--) {
        $j = $seed > 0 ? mt_rand(0, $i) : random_int(0, $i);
        $t = $arr[$i]; $arr[$i] = $arr[$j]; $arr[$j] = $t;
    }
    return $arr;
}

/**
 * 把两个（已洗牌的）名单按位一一配对，返回 [[甲, 乙], ...]。
 * 数量不等时以少的一方为准（多出的部分轮空）。
 */
function te_zip_pairs($listA, $listB) {
    $out = [];
    $n = min(count($listA), count($listB));
    for ($i = 0; $i < $n; $i++) $out[] = [$listA[$i], $listB[$i]];
    return $out;
}

/**
 * 首轮 / 平局时的自动配对：双方存活选手全员出战，随机一一配对。
 * 返回 [[midA, midB], ...]。
 */
function te_auto_pairs($state, $seed = 0) {
    $a = te_shuffle(te_alive_mids($state, 'A'), $seed);
    $b = te_shuffle(te_alive_mids($state, 'B'), $seed ? $seed + 977 : 0);
    return te_zip_pairs($a, $b);
}

/* ==================================================================== */
/* 出战名单：点兵点将 / 自告奋勇                                          */
/*                                                                      */
/* 规则：谁进了名单谁上场（两队各自凑人，人少一方为准），没进名单的在场选手 */
/*       本轮轮空 —— 不淘汰、不算输。名单随时可加可撤，主办方一键生成对阵。  */
/*       本轮还没生成对阵 → 名单就是本轮的；本轮已有对阵 → 名单先攒着当下一 */
/*       轮预备（这样「已经打完自己那场的人」可以先报名，本轮一结束就能开）。 */
/* ==================================================================== */

/**
 * 归一化出战名单：['A' => [['mid','by','at'], ...], 'B' => [...], 'log' => [...]]
 * 自动剔除已淘汰 / 换队 / 重复的人（不需要额外清理逻辑）。
 */
function te_lineup($state) {
    $raw = (isset($state['lineup']) && is_array($state['lineup'])) ? $state['lineup'] : [];
    $out = ['A' => [], 'B' => [], 'log' => []];
    foreach (['A', 'B'] as $k) {
        $seen = [];
        foreach ((array)($raw[$k] ?? []) as $one) {
            $mid = is_array($one) ? (string)($one['mid'] ?? '') : (string)$one;
            if ($mid === '' || isset($seen[$mid])) continue;
            if (te_side_of($state, $mid) !== $k) continue;   // 只认本队成员（换队 / 被移出后自动失效）
            if (!te_is_alive($state, $mid)) continue;        // 已淘汰的人自动移出名单
            $seen[$mid] = true;
            $out[$k][] = [
                'mid' => $mid,
                'by'  => (int)(is_array($one) ? ($one['by'] ?? 0) : 0),
                'at'  => (string)(is_array($one) ? ($one['at'] ?? '') : ''),
            ];
        }
    }
    foreach ((array)($raw['log'] ?? []) as $row) {
        if (is_array($row)) $out['log'][] = $row;
    }
    $out['log'] = array_slice($out['log'], 0, 40);           // 只留最近 40 条
    return $out;
}

/** 名单里是否已有这名成员 */
function te_lineup_has($state, $mid) {
    $lu = te_lineup($state);
    foreach (['A', 'B'] as $k) {
        foreach ($lu[$k] as $one) if ($one['mid'] === (string)$mid) return true;
    }
    return false;
}

/**
 * 这名成员在第 $round 轮之前还有没有没打完的场次。
 * 返回卡住的那一轮（0 = 前面都打完了，可以排进这一轮）。
 * 为什么要拦：前面没打完的人可能输掉被淘汰，排进下一轮这一场就白排了。
 */
function te_busy_before($state, $mid, $round) {
    $mid = (string)$mid;
    $round = (int)$round;
    if ($mid === '' || $round <= 0) return 0;
    foreach ((array)($state['matches'] ?? []) as $x) {
        $r = (int)($x['round'] ?? 0);
        if ($r <= 0 || $r >= $round) continue;
        if ($x['a'] !== $mid && $x['b'] !== $mid) continue;
        if (($x['status'] ?? '') !== 'confirmed') return $r;
    }
    return 0;
}

/** 能不能排进第 $round 轮：在场，且前面每一轮的场次都打完 */
function te_can_play_round($state, $mid, $round) {
    if (!te_is_alive($state, $mid)) return false;
    return te_busy_before($state, $mid, $round) === 0;
}

/**
 * 名单里可以排进第 $round 轮的成员（其余人被「前面还没打完」挡住，进 busy）。
 * 返回 ['A' => [mid...], 'B' => [mid...], 'busy' => [mid => 卡住的那一轮]]
 */
function te_lineup_ready($state, $round) {
    $lu = te_lineup($state);
    $out = ['A' => [], 'B' => [], 'busy' => []];
    foreach (['A', 'B'] as $k) {
        foreach ($lu[$k] as $one) {
            $busy = te_busy_before($state, $one['mid'], $round);
            if ($busy > 0) $out['busy'][$one['mid']] = $busy;
            else $out[$k][] = $one['mid'];
        }
    }
    return $out;
}

/**
 * 名单用于第几轮 = 「你现在正在排的那一轮」：
 *   1. 当前轮还没有任何场次 → 就是当前轮；
 *   2. 后面某一轮已经排过、而且还有没打完的 → 继续往那一轮补
 *      （例如第 2 轮先排了 2 场，还有人陆续打完第 1 轮，就继续排进第 2 轮）；
 *   3. 遇到一个还没有任何场次的轮次 → 就排那一轮（比如第 2 轮已经全部打完 → 开始排第 3 轮）。
 */
function te_lineup_round($state) {
    $cur = te_current_round($state);
    if (!te_round_exists($state, $cur)) return $cur;
    $r = $cur + 1;
    while ($r < 512) {
        if (!te_round_exists($state, $r)) return $r;                    // 空轮次 → 排这里
        if (te_round_pending_count($state, $r) > 0) return $r;          // 还没打完 → 继续往这里补
        $r++;                                                          // 这一轮全打完了 → 看下一轮
    }
    return $r;
}

/**
 * 按名单配对：两边各自洗牌后按位一一配对（多出来的人本轮轮空）。
 * **只排「前面轮次都打完」的人**：前面还有没打完的场次（可能输掉被淘汰）会先跳过，
 * 跳过的成员与卡住的轮次写进 $skipped（mid => 轮次），供前端提示。
 */
function te_lineup_pairs($state, $seed = 0, $round = 0, &$skipped = null) {
    $skipped = [];
    $round = ((int)$round > 0) ? (int)$round : te_lineup_round($state);
    $ready = te_lineup_ready($state, $round);
    $skipped = $ready['busy'];
    return te_zip_pairs(te_shuffle($ready['A'], $seed), te_shuffle($ready['B'], $seed ? $seed + 977 : 0));
}

/**
 * 校验单挑是否合法（供「人数较少一方指定对手」使用）。
 * $chal = [[挑战者mid, 目标mid], ...]
 * 返回 null 表示合法；否则返回错误文案。
 */
function te_validate_challenges($state, $chal) {
    if (!is_array($chal) || !$chal) return '请至少指定一名对手';

    $priv = te_privileged($state);
    if ($priv === null) {
        return '当前双方人数相等，不产生单挑权；本轮请改用系统自动配对';
    }
    $other = te_other_side($priv);

    $usedCh = [];
    $usedTg = [];
    foreach ($chal as $one) {
        if (!is_array($one) || count($one) < 2) return '单挑数据格式不正确';
        $ch = (string)$one[0];
        $tg = (string)$one[1];
        if ($ch === '' || $tg === '') return '挑战者与目标不能为空';
        if ($ch === $tg) return '不能指定自己为对手';
        if (te_side_of($state, $ch) !== $priv) {
            return '本轮单挑权在「' . te_side_name($state, $priv) . '」，只有该阵营可发起挑战';
        }
        if (te_side_of($state, $tg) !== $other) {
            return '只能指定对方阵营的选手作为对手';
        }
        if (!te_is_alive($state, $ch)) return '挑战者已被淘汰，无法发起单挑';
        if (!te_is_alive($state, $tg)) return '对手已被淘汰，请重新指定';
        if (isset($usedCh[$ch])) return '同一选手本轮只能发起一次单挑';
        if (isset($usedTg[$tg])) return '本轮不可多人挑选同一名对手';
        $usedCh[$ch] = true;
        $usedTg[$tg] = true;
    }
    return null;
}

/** 生成场次记录并追加进 state（不改动轮次推进，调用方随后自行 te_recompute） */
function te_make_matches(&$state, $pairs, $round) {
    $round = (int)$round;
    $created = [];
    if (!is_array($state['matches'] ?? null)) $state['matches'] = [];
    if (!isset($state['seq'])) $state['seq'] = 0;
    foreach ($pairs as $p) {
        $a = (string)$p[0];
        $b = (string)$p[1];
        if ($a === '' || $b === '') continue;
        $state['seq'] = (int)$state['seq'] + 1;
        $row = [
            'id'      => $state['seq'],
            'round'   => $round,
            'a'       => $a,
            'b'       => $b,
            'status'  => 'pending',
            'winner'  => null,
            'scoreA'  => null,
            'scoreB'  => null,
            'reports' => ['a' => null, 'b' => null],
            'at'      => date('Y-m-d H:i:s'),
            'decided' => '',
        ];
        $state['matches'][] = $row;
        $created[] = $row;
    }
    return $created;
}

/** 某成员在某轮已有的场次（含已确认） */
function te_member_round_match($state, $mid, $round) {
    foreach (te_round_matches($state, $round) as $x) {
        if ($x['a'] === $mid || $x['b'] === $mid) return $x;
    }
    return null;
}

/* ==================================================================== */
/* 结果                                                                  */
/* ==================================================================== */

function te_find_match($state, $id) {
    foreach ((array)($state['matches'] ?? []) as $x) {
        if ((int)$x['id'] === (int)$id) return $x;
    }
    return null;
}

/**
 * 确认一场比赛的结果：记录胜者与比分，并把负者淘汰。
 * $winner 必须是该场 a / b 之一。返回 true / false（找不到场次）。
 */
function te_apply_winner(&$state, $id, $winner, $scoreA = null, $scoreB = null, $decided = 'admin') {
    $idx = -1;
    foreach ((array)($state['matches'] ?? []) as $i => $x) {
        if ((int)$x['id'] === (int)$id) { $idx = $i; break; }
    }
    if ($idx < 0) return false;
    $x = &$state['matches'][$idx];
    if ($winner !== $x['a'] && $winner !== $x['b']) return false;

    $x['status']  = 'confirmed';
    $x['winner']  = $winner;
    $x['scoreA']  = ($scoreA === null ? $x['scoreA'] : (int)$scoreA);
    $x['scoreB']  = ($scoreB === null ? $x['scoreB'] : (int)$scoreB);
    $x['decided'] = (string)$decided;

    $loser = ($winner === $x['a']) ? $x['b'] : $x['a'];
    if (!is_array($state['eliminated'] ?? null)) $state['eliminated'] = [];
    $state['eliminated'][$loser] = true;

    unset($x);
    te_recompute($state);
    return true;
}

/* ==================================================================== */
/* 击败统计（已击败的对手数 / 击败榜）                                     */
/* ==================================================================== */

/**
 * 每位成员的战绩与「击败过谁」（战绩一律从已确认场次实时算，无需额外存储）。
 * 返回 mid => ['count','played','wins','losses','beats'=>[ ... ]]
 */
function te_beat_map($state) {
    $out = [];
    foreach ((array)($state['matches'] ?? []) as $x) {
        $a = (string)($x['a'] ?? '');
        $b = (string)($x['b'] ?? '');
        if ($a === '' || $b === '') continue;
        foreach ([$a, $b] as $mid) {
            if (!isset($out[$mid])) $out[$mid] = ['count' => 0, 'played' => 0, 'wins' => 0, 'losses' => 0, 'beats' => []];
        }
        if ((string)($x['status'] ?? '') !== 'confirmed') continue;
        $out[$a]['played']++;
        $out[$b]['played']++;
        $w = ($x['winner'] ?? null);
        if ($w === null || $w === '' || ($w !== $a && $w !== $b)) continue;
        $w     = (string)$w;
        $loser = ($w === $a) ? $b : $a;
        $sMe   = ($w === $a) ? $x['scoreA'] : $x['scoreB'];
        $sOp   = ($w === $a) ? $x['scoreB'] : $x['scoreA'];
        $out[$w]['count']++;
        $out[$w]['wins']++;
        $out[$loser]['losses']++;
        $out[$w]['beats'][] = [
            'mid'      => $loser,
            'name'     => te_member_name($state, $loser),
            'side'     => te_side_of($state, $loser),
            'round'    => (int)($x['round'] ?? 0),
            'id'       => (int)($x['id'] ?? 0),
            'scoreMe'  => ($sMe === null ? null : (int)$sMe),
            'scoreOpp' => ($sOp === null ? null : (int)$sOp),
            'at'       => (string)($x['at'] ?? ''),
        ];
    }
    foreach ($out as $mid => &$r) {
        usort($r['beats'], function ($p, $q) {
            if ($p['round'] !== $q['round']) return $p['round'] - $q['round'];
            return $p['id'] - $q['id'];
        });
    }
    unset($r);
    return $out;
}

/**
 * 击败榜：全员排名（击败数降序 → 出场少者优先 = 效率高 → 名字）+ 两队合计击倒数。
 * 并列同数者名次相同。
 */
function te_beat_board($state) {
    $map    = te_beat_map($state);
    $rows   = [];
    $totals = ['A' => 0, 'B' => 0];
    foreach (te_all_members($state) as $mid => $m) {
        $s = isset($map[$mid]) ? $map[$mid] : ['count' => 0, 'played' => 0, 'wins' => 0, 'losses' => 0, 'beats' => []];
        $totals[$m['side']] = (int)$totals[$m['side']] + (int)$s['count'];
        $rows[] = [
            'mid'      => $mid,
            'name'     => $m['name'],
            'tag'      => $m['tag'],
            'side'     => $m['side'],
            'sideName' => te_side_name($state, $m['side']),
            'alive'    => te_is_alive($state, $mid),
            'count'    => (int)$s['count'],
            'played'   => (int)$s['played'],
            'wins'     => (int)$s['wins'],
            'losses'   => (int)$s['losses'],
            'beats'    => $s['beats'],
        ];
    }
    usort($rows, function ($p, $q) {
        if ($p['count'] !== $q['count']) return $q['count'] - $p['count'];
        if ($p['played'] !== $q['played']) return $p['played'] - $q['played'];
        return strcmp((string)$p['name'], (string)$q['name']);
    });
    // 名次按排序结果顺位给出（同分者已由「出场少者优先 + 名字」定序，避免几十个人挤在同一个 #2）
    foreach ($rows as $i => &$r) $r['rank'] = $i + 1;
    unset($r);
    return ['rows' => $rows, 'totals' => $totals];
}

/* ==================================================================== */
/* 玩家视角                                                              */
/* ==================================================================== */

/** 比分（以该成员为视角） */
function te_score_of($x, $mid) {
    $isA = ($x['a'] === $mid);
    $me  = $isA ? $x['scoreA'] : $x['scoreB'];
    $op  = $isA ? $x['scoreB'] : $x['scoreA'];
    return [($me === null ? null : (int)$me), ($op === null ? null : (int)$op)];
}

/**
 * 某成员（mid）的完整赛事视角：阵营 / 是否存活 / 全部对局 / 当前轮对手。
 */
function te_player_view($state, $mid) {
    $m = te_member($state, $mid);
    if (!$m) return null;
    $side = $m['side'];
    $cur  = te_current_round($state);

    $hist = [];
    foreach ((array)($state['matches'] ?? []) as $x) {
        if ($x['a'] !== $mid && $x['b'] !== $mid) continue;
        $oppMid = ($x['a'] === $mid) ? $x['b'] : $x['a'];
        list($sMe, $sOp) = te_score_of($x, $mid);
        /* 双方各自上报的比分（自己 / 对手视角），供前端显示「我已上报 / 等待对手」 */
        $slotKey = ($x['a'] === $mid) ? 'a' : 'b';
        $opKey   = ($slotKey === 'a') ? 'b' : 'a';
        $reps    = (isset($x['reports']) && is_array($x['reports'])) ? $x['reports'] : [];
        $normRep = function ($r) {
            if (!is_array($r)) return null;
            return [
                'wins' => (int)($r['wins'] ?? 0),
                'opp'  => (int)($r['opp'] ?? 0),
                'note' => (string)($r['note'] ?? ''),
                'time' => (string)($r['time'] ?? ''),
            ];
        };
        $hist[] = [
            'id'        => (int)$x['id'],
            'round'     => (int)$x['round'],
            'label'     => te_round_label((int)$x['round']),
            'oppMid'    => $oppMid,
            'oppName'   => te_member_name($state, $oppMid),
            'oppSide'   => te_side_of($state, $oppMid),
            'a'         => $x['a'],
            'b'         => $x['b'],
            'aName'     => te_member_name($state, $x['a']),
            'bName'     => te_member_name($state, $x['b']),
            'status'    => $x['status'],
            'winner'    => $x['winner'],
            'win'       => ($x['winner'] !== null && $x['winner'] === $mid),
            'won'       => ($x['winner'] !== null && $x['winner'] === $mid),
            'scoreMe'   => $sMe,
            'scoreOpp'  => $sOp,
            'pending'   => ($x['status'] === 'pending'),
            'isCurrent' => ((int)$x['round'] === $cur),
            'myReport'  => $normRep($reps[$slotKey] ?? null),
            'oppReport' => $normRep($reps[$opKey] ?? null),
        ];
    }
    usort($hist, function ($p, $q) {
        if ((int)$p['round'] !== (int)$q['round']) return (int)$p['round'] - (int)$q['round'];
        return (int)$p['id'] - (int)$q['id'];
    });

    $opponents = [];
    foreach ($hist as $h) {
        if ((int)$h['round'] === $cur && $h['status'] === 'pending') {
            $opponents[] = ['mid' => $h['oppMid'], 'name' => $h['oppName'], 'side' => $h['oppSide'], 'matchId' => $h['id']];
        }
    }

    $bm = te_beat_map($state);
    $bs = isset($bm[$mid]) ? $bm[$mid] : ['count' => 0, 'played' => 0, 'wins' => 0, 'losses' => 0, 'beats' => []];

    return [
        'mid'       => $mid,
        'name'      => $m['name'],
        'tag'       => $m['tag'],
        'uid'       => (int)$m['uid'],
        'side'      => $side,
        'sideName'  => te_side_name($state, $side),
        'alive'     => te_is_alive($state, $mid),
        'round'     => $cur,
        'opponents' => $opponents,
        'match'     => $opponents ? $opponents[0] : null,
        'matches'   => $hist,
        // 已击败的对手数 / 击败过谁（战绩实时统计）
        'beatCount' => (int)$bs['count'],
        'beats'     => $bs['beats'],
        'played'    => (int)$bs['played'],
        'wins'      => (int)$bs['wins'],
        'losses'    => (int)$bs['losses'],
        'inLineup'  => te_lineup_has($state, $mid),
    ];
}

/** 按关键词（昵称 / 战网 ID）搜索成员；返回匹配列表（含玩家视角摘要） */
function te_search($state, $q, $limit = 20) {
    $q = te_clean_name($q);
    if ($q === '') return [];
    $ql = mb_strtolower($q);
    $out = [];
    foreach (te_all_members($state) as $mid => $m) {
        $hay = te_clean_name($m['name'] . ' ' . $m['tag']);
        $hayL = mb_strtolower($hay);
        if (mb_strpos($hayL, $ql) === false) continue;
        $out[] = [
            'mid'      => $mid,
            'name'     => $m['name'],
            'side'     => $m['side'],
            'sideName' => te_side_name($state, $m['side']),
            'alive'    => te_is_alive($state, $mid),
        ];
        if (count($out) >= $limit) break;
    }
    return $out;
}

/* ==================================================================== */
/* 自测（纯计算，php -r "require 'api/team_engine.php'; var_export(te_self_test());"） */
/* ==================================================================== */

/** 构造一个最小可用的 state（供测试 / 初始化用） */
function te_make_state($teamA, $teamB, $nameA = '雾都', $nameB = '啤酒屋') {
    $state = [
        'teams' => [
            'A' => ['key' => 'A', 'name' => $nameA, 'members' => []],
            'B' => ['key' => 'B', 'name' => $nameB, 'members' => []],
        ],
        'round'      => 0,
        'status'     => 'setup',
        'finished'   => false,
        'eliminated' => [],
        'matches'    => [],
        'seq'        => 0,
    ];
    foreach (['A' => $teamA, 'B' => $teamB] as $k => $list) {
        foreach ((array)$list as $m) {
            if (!is_array($m)) $m = ['mid' => (string)$m, 'name' => (string)$m];
            $state['teams'][$k]['members'][] = te_norm_member($m);
        }
    }
    $state['teams'] = te_norm_teams($state['teams']);
    return $state;
}

/**
 * 内置自测：覆盖首轮全员配对、单挑权归属、重复指定校验、淘汰推进与结束判定。
 * 返回 ['pass'=>bool, 'cases'=>[['name','ok','note'], ...]]。
 */
function te_self_test() {
    $cases = [];
    $add = function ($name, $ok, $note = '') use (&$cases) { $cases[] = ['name' => $name, 'ok' => (bool)$ok, 'note' => $note]; };

    /* ---------- 用例组 1：首轮阵营战全员配对 ---------- */
    $st = te_make_state(['a1', 'a2', 'a3', 'a4'], ['b1', 'b2', 'b3', 'b4']);
    $pairs = te_auto_pairs($st, 2026);
    $add('首轮配对数量 = min(4,4) = 4', count($pairs) === 4, 'got ' . count($pairs));
    $flat = [];
    foreach ($pairs as $p) { $flat[] = $p[0]; $flat[] = $p[1]; }
    $add('首轮全员出战（无重复、无遗漏）', count(array_unique($flat)) === 8, 'unique=' . count(array_unique($flat)));
    $cross = true;
    foreach ($pairs as $p) { if (te_side_of($st, $p[0]) === te_side_of($st, $p[1])) $cross = false; }
    $add('每场均为跨阵营配对', $cross);

    /* ---------- 用例组 2：轮次推进与淘汰统计 ---------- */
    te_make_matches($st, $pairs, 1);
    $add('场次已生成且全部 pending', count(te_round_matches($st, 1)) === 4 && te_round_pending_count($st, 1) === 4);

    // 前 2 场 A 胜、后 2 场 B 胜 → 双方各淘汰 2 人、各剩 2 人
    $i = 0;
    foreach (te_round_matches($st, 1) as $x) {
        $winner = ($i < 2) ? $x['a'] : $x['b'];
        te_apply_winner($st, $x['id'], $winner, 2, 1, 'test');
        $i++;
    }
    te_recompute($st);
    $add('首轮结束自动推进（round=1，当前第 2 轮）', (int)$st['round'] === 1 && te_current_round($st) === 2, 'round=' . $st['round']);
    $add('负者被淘汰（A 剩 2 / B 剩 2）', te_side_alive_count($st, 'A') === 2 && te_side_alive_count($st, 'B') === 2);
    $add('人数相等时无单挑权', te_privileged($st) === null);

    /* ---------- 用例组 3：单挑权与单挑校验 ---------- */
    $st2 = te_make_state(['a1', 'a2'], ['b1', 'b2']);
    $st2['eliminated']['a2'] = true;      // A 剩 1 人、B 剩 2 人 → 单挑权归 A
    $st2['round'] = 1;                    // 模拟首轮已打完
    te_recompute($st2);
    $add('人数较少一方获得单挑权（A）', te_privileged($st2) === 'A', 'priv=' . var_export(te_privileged($st2), true));
    $add('合法单挑（A 指定 B）通过', te_validate_challenges($st2, [['a1', 'b1']]) === null, (string)te_validate_challenges($st2, [['a1', 'b1']]));
    $add('非单挑权阵营发起被拒', te_validate_challenges($st2, [['b1', 'a1']]) !== null);
    $add('不可多人挑选同一人', te_validate_challenges($st2, [['a1', 'b1'], ['a1', 'b1']]) !== null);
    $add('不能指定已淘汰选手', te_validate_challenges($st2, [['a1', 'a2']]) !== null);
    $add('不能指定自己', te_validate_challenges($st2, [['a1', 'a1']]) !== null);

    /* ---------- 用例组 4：单挑轮次推进与结算 ---------- */
    $st3 = $st2;
    te_make_matches($st3, [['a1', 'b1']], 2);        // A 仅剩 a1，指定 b1；b2 轮空
    $add('单挑轮次生成 1 场（b2 轮空）', count(te_round_matches($st3, 2)) === 1);
    $m3 = te_round_matches($st3, 2)[0];
    te_apply_winner($st3, $m3['id'], 'a1', 2, 0, 'test');   // b1 淘汰 → B 剩 b2
    te_recompute($st3);
    $add('第 2 轮结束推进到第 3 轮', (int)$st3['round'] === 2 && te_current_round($st3) === 3);

    $m4 = te_make_matches($st3, [['a1', 'b2']], 3)[0];
    te_apply_winner($st3, $m4['id'], 'b2', 0, 2, 'test');   // a1 淘汰 → A 全员出局
    te_recompute($st3);
    $add('一方全员出局 → 赛事结束', te_is_finished($st3) === true && $st3['status'] === 'finished');
    $add('胜方阵营判定为 B', te_winner_side($st3) === 'B', 'winner=' . var_export(te_winner_side($st3), true));

    /* ---------- 用例组 5：玩家视角 ---------- */
    $pv = te_player_view($st, 'a1');
    $add('玩家视角：阵营 / 对局回放', $pv && $pv['side'] === 'A' && count($pv['matches']) === 1, 'matches=' . ($pv ? count($pv['matches']) : -1));
    $mv = $pv ? $pv['matches'][0] : null;
    $add('玩家视角：胜负标记与胜者一致', $mv && ($mv['win'] === ($mv['winner'] === 'a1')));

    /* ---------- 用例组 6：出战名单（点兵点将 / 自告奋勇） ---------- */
    $st4 = te_make_state(['a1', 'a2', 'a3'], ['b1', 'b2']);
    $st4['lineup'] = [
        'A' => [['mid' => 'a1', 'by' => 0, 'at' => ''], ['mid' => 'a2', 'by' => 0, 'at' => ''],
                ['mid' => 'a9', 'by' => 0, 'at' => ''], ['mid' => 'a1', 'by' => 0, 'at' => '']],
        'B' => [['mid' => 'b1', 'by' => 0, 'at' => '']],
        'log' => [],
    ];
    $lu = te_lineup($st4);
    $add('名单剔除不存在的人与重复项（A 队 2 人）', count($lu['A']) === 2, 'A=' . count($lu['A']));
    $add('名单按阵营归位（B 队 1 人）', count($lu['B']) === 1);
    $add('本轮尚无对阵 → 名单用于本轮（第 1 轮）', te_lineup_round($st4) === 1, 'round=' . te_lineup_round($st4));
    $st4['eliminated']['a2'] = true;
    $add('已淘汰者自动移出名单', count(te_lineup($st4)['A']) === 1);
    unset($st4['eliminated']['a2']);

    $pairs6 = te_lineup_pairs($st4, 2026);
    $add('按名单配对 = min(3,1) = 1 场（人少一方为准）', count($pairs6) === 1, 'got ' . count($pairs6));
    te_make_matches($st4, $pairs6, 1);
    $add('本轮已有对阵 → 名单转为下一轮预备（第 2 轮）', te_lineup_round($st4) === 2, 'round=' . te_lineup_round($st4));

    /* ---------- 用例组 7：击败统计 ---------- */
    $m6 = te_round_matches($st4, 1)[0];
    te_apply_winner($st4, $m6['id'], 'a1', 2, 1, 'test');
    $bd = te_beat_board($st4);
    $top = $bd['rows'][0];
    $add('击败榜：胜者+1（a1 击败 1 人）', $top['mid'] === 'a1' && (int)$top['count'] === 1, 'top=' . $top['mid'] . '/' . $top['count']);
    $add('击败榜：记录了击败过谁（b1）', count($top['beats']) === 1 && $top['beats'][0]['mid'] === 'b1');
    $add('击败榜：两队合计击倒数', (int)$bd['totals']['A'] === 1 && (int)$bd['totals']['B'] === 0,
        'A=' . $bd['totals']['A'] . ' B=' . $bd['totals']['B']);
    $add('击败榜：名次顺位（同分按出场少→名字定序）',
        $bd['rows'][0]['rank'] === 1 && $bd['rows'][1]['rank'] === 2 && $bd['rows'][2]['rank'] === 3,
        'r=' . $bd['rows'][0]['rank'] . '/' . $bd['rows'][1]['rank'] . '/' . $bd['rows'][2]['rank']);
    $add('玩家视角带「已击败 N 人」', (int)te_player_view($st4, 'a1')['beatCount'] === 1);

    /* ---------- 用例组 8：前面轮次没打完的人，不能排进下一轮 ---------- */
    $st8 = te_make_state(['a1', 'a2'], ['b1', 'b2']);
    te_make_matches($st8, [['a1', 'b1']], 1);        // 第 1 轮：a1 vs b1（还没打）；a2 / b2 轮空
    $st8['lineup'] = [
        'A'   => [['mid' => 'a1', 'by' => 0, 'at' => ''], ['mid' => 'a2', 'by' => 0, 'at' => '']],
        'B'   => [['mid' => 'b1', 'by' => 0, 'at' => ''], ['mid' => 'b2', 'by' => 0, 'at' => '']],
        'log' => [],
    ];
    $add('名单目标轮次 = 第 2 轮（第 1 轮已有对阵）', te_lineup_round($st8) === 2, 'round=' . te_lineup_round($st8));

    $ready8 = te_lineup_ready($st8, 2);
    $add('第 1 轮还没打完的人不算「可出战」（a1 / b1 被挡住）',
        count($ready8['A']) === 1 && count($ready8['B']) === 1 &&
        $ready8['A'][0] === 'a2' && isset($ready8['busy']['a1']) && isset($ready8['busy']['b1']),
        json_encode($ready8));
    $add('busy 里带上卡住的轮次（第 1 轮）', (int)$ready8['busy']['a1'] === 1, json_encode($ready8['busy']));

    $skip8 = null;
    $p8 = te_lineup_pairs($st8, 7, 0, $skip8);
    $add('按名单配对时自动跳过他们（只排 a2 vs b2 一场）',
        count($p8) === 1 && ($p8[0][0] === 'a2' || $p8[0][1] === 'a2') && ($p8[0][0] === 'b2' || $p8[0][1] === 'b2'),
        json_encode($p8));
    $add('跳过的人记在 $skipped（供前端提示）', isset($skip8['a1']) && isset($skip8['b1']), json_encode($skip8));

    /* a1 赢下第 1 轮 → 立刻变回可排；b1 输掉被淘汰 → 排不了（并自动移出名单） */
    $m8 = te_round_matches($st8, 1)[0];
    te_apply_winner($st8, $m8['id'], 'a1', 2, 0, 'test');
    $add('a1 打完自己那场后立刻可排进第 2 轮', te_can_play_round($st8, 'a1', 2) === true);
    $add('b1 输掉被淘汰 → 排不了，并自动移出名单',
        te_can_play_round($st8, 'b1', 2) === false && te_lineup_has($st8, 'b1') === false);

    /* ---------- 用例组 9：名单排到哪一轮（继续往同一轮加人，而不是跳到下一轮） ---------- */
    $st9 = te_make_state(['a1', 'a2'], ['b1', 'b2']);
    $add('还没有任何对阵 → 名单排当前轮（第 1 轮）', te_lineup_round($st9) === 1, 'round=' . te_lineup_round($st9));
    te_make_matches($st9, [['a1', 'b1']], 1);
    $add('第 1 轮已排但没打完 → 名单排第 2 轮', te_lineup_round($st9) === 2, 'round=' . te_lineup_round($st9));
    te_make_matches($st9, [['a2', 'b2']], 2);
    $add('第 2 轮已排、还没打完 → 名单继续排第 2 轮（可以往里加人）',
        te_lineup_round($st9) === 2, 'round=' . te_lineup_round($st9));
    $m9 = te_round_matches($st9, 2)[0];
    te_apply_winner($st9, $m9['id'], 'a2', 2, 0, 'test');
    $add('第 2 轮全部打完 → 名单自动转到第 3 轮', te_lineup_round($st9) === 3, 'round=' . te_lineup_round($st9));

    $pass = true;
    foreach ($cases as $c) if (!$c['ok']) { $pass = false; break; }
    return ['pass' => $pass, 'cases' => $cases];
}
