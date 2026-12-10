<?php
/**
 * 双战队对抗（阵营战）接口  api/team.php
 *
 * 赛事：雾都 & 啤酒屋中秋友谊赛（64 vs 64 · 双职业征服）
 * 规则与算法见 api/team_engine.php（纯算法库）。
 *
 * 数据文件：data/events/{slug}/team.json（与赛事 slug 对应，独立于 matches.json）
 *
 * 接口一览（?action=）：
 *   公开：  GET  state       赛事状态（阵营人数 / 单挑权 / 当前轮对阵 / 我的对手）
 *           GET  search      按昵称或战网 ID 查人 → 定位"我"与当前对手
 *   选手：  POST challenge   人数较少一方指定对手（单挑）
 *           POST report      上报比分（双方一致自动确认，负者淘汰）
 *   主办方：POST init        建立阵营（两队名单）并按规则生成首轮阵营战对阵
 *           POST auto_pair   本轮自动配对（双方人数相等时使用）
 *           POST set_result  主办方直接判定某场胜负
 *           POST remove_match 删除某场（误操作纠正）
 *           POST advance     手动推进/结算（mode=settle 结算并结束赛事：按剩余人数判胜负 + 标记赛事已结束）
 *           POST reset       清空本赛事阵营战数据
 *           GET  selftest    运行算法自测（排障用）
 */

/* ---------- session（与 tournament.php 共用，保证小程序 session 桥接可用） ---------- */
$sessDir = __DIR__ . '/../data/session';
if ((is_dir($sessDir) || @mkdir($sessDir, 0775, true)) && is_writable($sessDir)) {
    ini_set('session.save_path', $sessDir);
}
ini_set('session.gc_maxlifetime', 30 * 86400);
@session_set_cookie_params(30 * 86400, '/', '', false, true);
session_start();

header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

require_once __DIR__ . '/team_engine.php';

/* mbstring 缺失时的兼容实现（宝塔等环境通常已启用 mbstring） */
if (!function_exists('mb_strlen')) {
    function mb_strlen($s) { preg_match_all('/./us', (string)$s, $m); return count($m[0]); }
}
if (!function_exists('mb_substr')) {
    function mb_substr($s, $start, $len = null) {
        preg_match_all('/./us', (string)$s, $m);
        $chars = $m[0];
        if ($len === null) $len = count($chars) - $start;
        return implode('', array_slice($chars, $start, $len));
    }
}
if (!function_exists('mb_strtolower')) { function mb_strtolower($s) { return strtolower((string)$s); } }
if (!function_exists('mb_strpos')) { function mb_strpos($h, $n, $o = 0) { return strpos((string)$h, (string)$n, $o); } }

$rootDir   = __DIR__ . '/../data';
$eventsDir = $rootDir . '/events';
$usersFile = $rootDir . '/users.json';
$regFile   = $rootDir . '/events.json';

/* ================= 基础工具 ================= */

function respond($arr, $code = 200) {
    http_response_code($code);
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');
    header('Expires: 0');
    echo json_encode($arr, JSON_UNESCAPED_UNICODE);
    exit;
}
function err($msg, $code = 400) { respond(['ok' => false, 'message' => $msg], $code); }
function ok($payload = []) { respond(array_merge(['ok' => true], $payload)); }

function json_read($file, $default = null) {
    if (!is_file($file)) return $default;
    $s = @file_get_contents($file);
    if ($s === false || $s === '') return $default;
    $d = json_decode($s, true);
    return is_array($d) ? $d : $default;
}
function json_write($file, $arr) {
    $dir = dirname($file);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $s = json_encode($arr, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT);
    if ($s === false) return false;
    $tmp = $file . '.tmp';
    if (@file_put_contents($tmp, $s) === false) return false;
    if (@rename($tmp, $file)) return true;      // 原子替换（Linux）
    @unlink($file);
    if (@rename($tmp, $file)) return true;
    @unlink($tmp);
    return @file_put_contents($file, $s) !== false;   // 兜底直接写入
}

function clean_str($s, $max = 500) {
    $s = is_string($s) ? trim($s) : '';
    $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/u', '', $s);
    return mb_substr($s, 0, $max);
}

function slug_ok($s) { return preg_match('/^[A-Za-z0-9][A-Za-z0-9_\-]{1,39}$/', (string)$s) === 1; }

function load_users() {
    global $usersFile;
    return json_read($usersFile, ['seq' => 0, 'users' => []]);
}
function display_user_name($u) {
    return trim((string)($u['nick'] ?? '')) !== '' ? (string)$u['nick'] : (string)($u['u'] ?? '');
}

/* ================= 登录态（与 tournament.php 保持一致的表态） ================= */

function logged_uid() {
    return isset($_SESSION['tu_uid']) ? (int)$_SESSION['tu_uid'] : null;
}
function is_admin() {
    if (!empty($_SESSION['hs_admin'])) return true;
    $uid = logged_uid();
    if ($uid) {
        $u = null;
        foreach (load_users()['users'] as $x) { if ((int)$x['id'] === $uid) { $u = $x; break; } }
        if ($u && !empty($u['adm'])) return true;
    }
    return false;
}
function need_login() {
    $uid = logged_uid();
    if (!$uid) err('请先登录', 401);
    return $uid;
}
function need_admin() {
    if (!is_admin()) err('未登录或权限不足，请先进入管理后台登录', 401);
}

/* ================= 赛事定位 / 数据读写 ================= */

function team_dir($slug) {
    global $eventsDir;
    return $eventsDir . '/' . $slug;
}
function team_file($slug) {
    return team_dir($slug) . '/team.json';
}
/**
 * 本赛事成绩上报方式（沿用赛事设置里的 event.json → reportMode）：
 *   both   双方各自上报，两份一致才生效（不一致转争议）；
 *   winner 仅胜者上报，提交即生效（负者直接淘汰，负方无需操作）。
 */
function team_report_mode($slug) {
    $ev = json_read(team_dir($slug) . '/event.json', []);
    return (((string)($ev['reportMode'] ?? 'both')) === 'winner') ? 'winner' : 'both';
}
/**
 * 阵营战「结算 / 结束」时把赛事整体标记为「已结束」（写 event.json 的 stage）。
 * 阵营战引擎不碰 event.json，赛事中心与赛事详情页的「已结束」标识靠这里同步。
 */
function team_mark_event_finished($slug) {
    $f = team_dir($slug) . '/event.json';
    $ev = json_read($f, null);
    if (!is_array($ev) || !$ev) return false;
    if ((string)($ev['stage'] ?? '') === 'finished') return true;
    $ev['stage'] = 'finished';
    $ev['updated'] = date('Y-m-d H:i:s');
    return json_write($f, $ev);
}
/** 读取阵营战数据；未开设返回 null */
function team_load($slug) {
    $d = json_read(team_file($slug), null);
    if (!is_array($d) || !isset($d['teams'])) return null;
    $d['teams'] = te_norm_teams($d['teams']);
    if (!is_array($d['matches'] ?? null)) $d['matches'] = [];
    if (!is_array($d['eliminated'] ?? null)) $d['eliminated'] = [];
    foreach (['round' => 0, 'seq' => 0] as $k => $v) { if (!isset($d[$k])) $d[$k] = $v; }
    if (!isset($d['status'])) $d['status'] = 'setup';
    if (!isset($d['finished'])) $d['finished'] = false;
    if (!isset($d['bestOf'])) $d['bestOf'] = 3;
    // 场次字段归一化（兼容历史数据 / 大小写差异）
    foreach ($d['matches'] as $i => $x) {
        if (!is_array($x)) { unset($d['matches'][$i]); continue; }
        $rep = (isset($x['reports']) && is_array($x['reports'])) ? $x['reports'] : [];
        $d['matches'][$i] = [
            'id'      => (int)($x['id'] ?? 0),
            'round'   => (int)($x['round'] ?? 1),
            'a'       => (string)($x['a'] ?? ''),
            'b'       => (string)($x['b'] ?? ''),
            'status'  => in_array(($x['status'] ?? ''), ['pending', 'confirmed', 'disputed'], true) ? $x['status'] : 'pending',
            'winner'  => (isset($x['winner']) && $x['winner'] !== null && $x['winner'] !== '') ? (string)$x['winner'] : null,
            'scoreA'  => (isset($x['scoreA']) && $x['scoreA'] !== null) ? (int)$x['scoreA'] : null,
            'scoreB'  => (isset($x['scoreB']) && $x['scoreB'] !== null) ? (int)$x['scoreB'] : null,
            'reports' => [
                'a' => ($rep['a'] ?? $rep['A'] ?? null),
                'b' => ($rep['b'] ?? $rep['B'] ?? null),
            ],
            'decided' => (string)($x['decided'] ?? ''),
            'at'      => (string)($x['at'] ?? ''),
        ];
    }
    $d['matches'] = array_values($d['matches']);
    // 出战名单（点兵点将 / 自告奋勇）：老数据里没有这个字段，这里补上默认结构
    if (!isset($d['lineup']) || !is_array($d['lineup'])) $d['lineup'] = [];
    foreach (['A', 'B'] as $k) {
        if (!isset($d['lineup'][$k]) || !is_array($d['lineup'][$k])) $d['lineup'][$k] = [];
    }
    if (!isset($d['lineup']['log']) || !is_array($d['lineup']['log'])) $d['lineup']['log'] = [];
    te_recompute($d);
    return $d;
}
function team_save($slug, $state) {
    $state['updated'] = date('Y-m-d H:i:s');
    return json_write(team_file($slug), $state);
}

/** 取赛事显示名（events.json → event.json） */
function event_display_name($slug) {
    global $eventsDir, $regFile;
    $reg = json_read($regFile, ['list' => []]);
    foreach (($reg['list'] ?? []) as $r) {
        if (strcasecmp((string)$r['slug'], $slug) === 0) return (string)$r['name'];
    }
    $ev = json_read($eventsDir . '/' . $slug . '/event.json', []);
    return (string)($ev['name'] ?? $slug);
}

/** 参赛账号库：把名单名称解析为已注册 uid（精确匹配战网 ID / 昵称 / 用户名） */
function team_resolve_uid($users, $name) {
    $n = te_clean_name($name);
    if ($n === '') return 0;
    $nl = mb_strtolower($n);
    $hasTag = (mb_strpos($n, '#') !== false);
    foreach ($users['users'] as $u) {
        $bt = te_clean_name($u['bt'] ?? '');
        if ($bt !== '' && mb_strtolower($bt) === $nl) return (int)$u['id'];
    }
    if (!$hasTag) {   // 未带 #tag 时才退回昵称 / 用户名匹配，避免误判
        foreach ($users['users'] as $u) {
            if (mb_strtolower(te_clean_name(display_user_name($u))) === $nl) return (int)$u['id'];
            if (mb_strtolower(te_clean_name($u['u'] ?? '')) === $nl) return (int)$u['id'];
        }
    }
    return 0;
}

/**
 * 在「本赛事已通过审核的报名名单」里找这名选手（主办方补人时通常直接抄报名用的昵称 / 战网 ID）。
 * 匹配顺序：① 战网 ID 精确相等 → ② 唯一「包含」匹配（如只输入 "晨息" 也能带出 啤酒屋丨晨息#5959）。
 * 返回 ['uid'=>n,'name'=>战网ID] ；命中多个时返回 ['ambiguous'=>[战网ID...]] ；找不到返回 null。
 */
function team_find_registrant($slug, $q) {
    $q = te_clean_name($q);
    if ($q === '') return null;
    $ql = mb_strtolower($q);
    $pl = json_read(team_dir($slug) . '/players.json', ['list' => []]);
    $fuzzy = [];
    foreach ((array)($pl['list'] ?? []) as $p) {
        if (($p['status'] ?? '') !== 'approved') continue;
        $bt = trim((string)($p['battletag'] ?? ''));
        if ($bt === '') continue;
        if (mb_strtolower(te_clean_name($bt)) === $ql) {
            return ['uid' => (int)($p['uid'] ?? 0), 'name' => $bt];
        }
        if (mb_strpos(mb_strtolower(te_clean_name($bt)), $ql) !== false) {
            $fuzzy[] = ['uid' => (int)($p['uid'] ?? 0), 'name' => $bt];
        }
    }
    if (count($fuzzy) === 1) return $fuzzy[0];
    if (count($fuzzy) > 1) return ['ambiguous' => array_slice(array_column($fuzzy, 'name'), 0, 8)];
    return null;
}

/** 名称列表 → 规范成员数组（自动解析 uid、去重、生成 mid） */
function team_build_members($names, $users) {
    $out = [];
    $seenMid = [];
    $seenName = [];
    foreach ((array)$names as $raw) {
        if (is_array($raw)) {
            $name = trim((string)($raw['name'] ?? $raw['tag'] ?? ''));
            $uid  = (int)($raw['uid'] ?? 0);
        } else {
            $name = trim((string)$raw);
            $uid  = 0;
        }
        $name = clean_str($name, 40);
        if ($name === '') continue;
        $key = mb_strtolower(te_clean_name($name));
        if (isset($seenName[$key])) continue;      // 同队重名去重
        $seenName[$key] = true;
        if ($uid <= 0) $uid = team_resolve_uid($users, $name);
        $m = te_norm_member(['uid' => $uid, 'name' => $name, 'tag' => $name]);
        $mid = $m['mid'];
        if ($mid === '' || $mid === 'n:') continue;
        if (isset($seenMid[$mid])) {               // mid 冲突（同名/同 uid）→ 加序号
            $i = 2;
            while (isset($seenMid[$mid . '#' . $i])) $i++;
            $mid = $mid . '#' . $i;
            $m['mid'] = $mid;
        }
        $seenMid[$mid] = true;
        $out[] = $m;
    }
    return $out;
}

/** 文本（每行一个名字）或数组 → 名称数组 */
function team_split_names($v) {
    if (is_array($v)) return $v;
    $v = (string)$v;
    $v = str_replace(["\r\n", "\r", '，', ',', '、', ';', '；'], "\n", $v);
    $out = [];
    foreach (explode("\n", $v) as $line) {
        $line = trim($line);
        if ($line !== '') $out[] = $line;
    }
    return $out;
}

/* ================= 单挑匹配窗口（限时匹配 · 抽签 · 补选） =================
 *
 * 第 2 轮起每轮流程：
 *   ① 主匹配窗口（默认 60min）：单挑权方（人数少的一方）提交/改选挑战意向，
 *      窗口内不锁定、可随时撤回，挑战关系公开；
 *   ② 结算抽签：某目标仅 1 人挑战 → 直接成场；
 *      多人抢同一目标 → 抽签定 1 人中签成场，其余人进入补选；
 *   ③ 补选窗口（默认 30min）：仍未匹配的单挑权方选手可继续选，
 *      先到先得（选中即锁定成场）；窗口到点仍未匹配 → 本轮轮空；
 *   ④ 生成本轮场次，等待上报比分。
 * 抽签记录（含随机种子与下标）写入轮次日志，可复盘公示。
 * 时间推进无需定时任务：任何人打开页面 / 提交都会按服务器时间结算。
 */

/** 阵营战可调参数 */
function team_cfg($state, $key = null) {
    $c = (isset($state['config']) && is_array($state['config'])) ? $state['config'] : [];
    $out = [
        'windowMin'  => max(1, min(720, (int)($c['windowMin'] ?? 60))),
        'repickMin'  => max(1, min(720, (int)($c['repickMin'] ?? 30))),
        'publicPick' => array_key_exists('publicPick', $c) ? !empty($c['publicPick']) : true,
        // 超时仍未匹配 → 随机分配对手（false 则记为该选手本轮轮空）
        'autoAssign' => array_key_exists('autoAssign', $c) ? !empty($c['autoAssign']) : true,
    ];
    return $key === null ? $out : $out[$key];
}

/** 新建本轮匹配会话（主匹配窗口）；旧会话归档到 sessionHistory */
function team_session_new(&$state, $round, $priv, $nowTs) {
    if (isset($state['session']) && is_array($state['session'])) {
        $old = (int)($state['session']['round'] ?? 0);
        if ($old > 0 && $old !== (int)$round) {
            if (!isset($state['sessionHistory']) || !is_array($state['sessionHistory'])) $state['sessionHistory'] = [];
            $state['sessionHistory'][(string)$old] = $state['session'];
            if (count($state['sessionHistory']) > 20) {   // 只留最近 20 轮
                $keys = array_keys($state['sessionHistory']);
                sort($keys, SORT_NUMERIC);
                while (count($state['sessionHistory']) > 20) unset($state['sessionHistory'][array_shift($keys)]);
            }
        }
    }
    $state['session'] = [
        'round'      => (int)$round,
        'phase'      => 'window',          // window 主匹配 / repick 补选 / done 已结束
        'privileged' => $priv,
        'openedAt'   => date('Y-m-d H:i:s', $nowTs),
        'openedTs'   => $nowTs,
        'deadline'   => $nowTs + team_cfg($state, 'windowMin') * 60,
        'picks'      => [],                // 挑战者 mid => 目标 mid（窗口内可改选）
        'queue'      => [],                // 补选队列：mid => true
        'log'        => [],                // 抽签 / 轮空记录
        'settledAt'  => '',
        'closedAt'   => '',
    ];
}

/** 窗口结算：1 人挑战直接成场；多人抢同一目标 → 抽签；其余进补选 */
function team_settle_window(&$state, $nowTs = null) {
    $nowTs = $nowTs ?: time();
    $s = &$state['session'];
    $round = (int)$s['round'];

    $byTarget = [];
    foreach ((array)($s['picks'] ?? []) as $ch => $tg) {
        if ((string)$tg === '') continue;
        $byTarget[(string)$tg][] = (string)$ch;
    }

    $locked = [];
    $log = [];
    foreach ($byTarget as $tg => $list) {
        sort($list);
        $n = count($list);
        if ($n === 1) {
            $winner = $list[0];
            $log[] = ['target' => $tg, 'targetName' => te_member_name($state, $tg),
                      'challengers' => $list, 'winner' => $winner, 'winnerName' => te_member_name($state, $winner),
                      'mode' => 'single'];
        } else {
            // 可复核抽签：先定种子，再在名单上取随机下标（公示种子即可复算）
            $seed = random_int(1, 999999999);
            mt_srand($seed);
            $idx = mt_rand(0, $n - 1);
            $winner = $list[$idx];
            $log[] = ['target' => $tg, 'targetName' => te_member_name($state, $tg),
                      'challengers' => $list, 'winner' => $winner, 'winnerName' => te_member_name($state, $winner),
                      'mode' => 'lottery', 'seed' => $seed, 'index' => $idx];
        }
        $locked[] = [$winner, $tg];
    }
    if ($locked) te_make_matches($state, $locked, $round);

    // 补选队列 = 单挑权方中「本轮还没有对局」的在场选手
    //（含抽签落选者，也含窗口内没来得及选人的，机会均等）
    $taken = [];
    foreach (te_round_matches($state, $round) as $x) { $taken[$x['a']] = true; $taken[$x['b']] = true; }
    $queue = [];
    $priv = (string)($s['privileged'] ?? '');
    if ($priv !== '') {
        foreach (te_alive_mids($state, $priv) as $m) {
            if (!isset($taken[$m])) $queue[$m] = true;
        }
    }

    $s['picks'] = [];
    $s['log'] = $log;
    $s['settledAt'] = date('Y-m-d H:i:s', $nowTs);
    if ($queue) {
        $s['phase'] = 'repick';
        $s['queue'] = $queue;
        $s['deadline'] = $nowTs + team_cfg($state, 'repickMin') * 60;
    } else {
        $s['phase'] = 'done';
        $s['queue'] = [];
        $s['deadline'] = 0;
        $s['closedAt'] = date('Y-m-d H:i:s', $nowTs);
    }
    unset($s);
    return true;
}

/**
 * 补选结束：超时仍未匹配的选手 → 随机分配对手（默认）；
 * 若关闭「超时随机分配」，则记为该选手本轮轮空。
 */
function team_finish_repick(&$state, $nowTs = null) {
    $nowTs = $nowTs ?: time();
    $s = &$state['session'];
    $round = (int)$s['round'];
    $queue = array_keys((array)($s['queue'] ?? []));
    $pairs = [];

    if ($queue && team_cfg($state, 'autoAssign')) {
        $priv = (string)($s['privileged'] ?? '');
        $taken = [];
        foreach (te_round_matches($state, $round) as $x) { $taken[$x['a']] = true; $taken[$x['b']] = true; }
        $free = [];
        if ($priv !== '') {
            foreach (te_alive_mids($state, te_other_side($priv)) as $m) {
                if (!isset($taken[$m])) $free[] = $m;
            }
        }
        if ($free) {
            // 可复核抽签：同一种子下打乱两份名单后按位配对
            $seed = random_int(1, 999999999);
            mt_srand($seed);
            $shuffle = function ($arr) {
                for ($i = count($arr) - 1; $i > 0; $i--) {
                    $j = mt_rand(0, $i);
                    $t = $arr[$i]; $arr[$i] = $arr[$j]; $arr[$j] = $t;
                }
                return $arr;
            };
            $queue = $shuffle($queue);
            $free = $shuffle($free);
            $n = min(count($queue), count($free));
            for ($i = 0; $i < $n; $i++) {
                $pairs[] = [$queue[$i], $free[$i]];
                $s['log'][] = [
                    'target' => $free[$i], 'targetName' => te_member_name($state, $free[$i]),
                    'challengers' => [], 'winner' => $queue[$i],
                    'winnerName' => te_member_name($state, $queue[$i]), 'mode' => 'auto', 'seed' => $seed,
                ];
                unset($s['queue'][$queue[$i]]);
            }
            if ($pairs) te_make_matches($state, $pairs, $round);
        }
    }

    // 仍留在队列里的（无对手可配 / 已关闭随机分配）→ 本轮轮空
    foreach ((array)($s['queue'] ?? []) as $mid => $_) {
        $s['log'][] = ['target' => '', 'targetName' => '', 'challengers' => [], 'winner' => '',
                       'winnerName' => te_member_name($state, (string)$mid), 'mode' => 'bye'];
    }
    $s['queue'] = [];
    $s['phase'] = 'done';
    $s['deadline'] = 0;
    $s['closedAt'] = date('Y-m-d H:i:s', $nowTs);
    unset($s);
    return true;
}

/** 时间驱动推进：主窗口到点 → 结算；补选到点或队列清空 → 结束补选 */
function team_tick(&$state, $nowTs = null) {
    $nowTs = $nowTs ?: time();
    if (te_is_finished($state)) return false;
    $round = te_current_round($state);

    $hasSession = isset($state['session']) && is_array($state['session'])
        && (int)($state['session']['round'] ?? 0) === $round;
    if ($hasSession) {
        $s = $state['session'];
        if ($s['phase'] === 'window' && $nowTs >= (int)($s['deadline'] ?? 0)) return team_settle_window($state, $nowTs);
        if ($s['phase'] === 'repick' && ($nowTs >= (int)($s['deadline'] ?? 0) || !count((array)($s['queue'] ?? [])))) {
            return team_finish_repick($state, $nowTs);
        }
        return false;
    }

    if ($round <= 1) return false;                      // 首轮由 init 直接生成对阵
    if (te_round_exists($state, $round)) return false;  // 本轮已有场次（含旧流程数据）→ 不再开窗口
    $priv = te_privileged($state);
    if ($priv === null) return false;                   // 平局轮：无单挑权，由主办方自动配对
    team_session_new($state, $round, $priv, $nowTs);
    return true;
}

/** 读取赛事并把窗口状态推进到当前时间（有变化则落盘） */
function team_open($slug) {
    $state = team_load($slug);
    if ($state === null) return null;
    if (team_tick($state)) team_save($slug, $state);
    return $state;
}

/**
 * 依据全部「已确认」场次重算淘汰表与结束标记。
 * 改判 / 撤销成绩后必须调用 —— 否则旧负者会一直滞留在 eliminated 里（人被淘汰了却还在名单上），
 * 或者已经撤销了最后一场却仍显示「赛事已结束」。
 */
function team_rebuild_eliminated(&$state) {
    $elim = [];
    foreach ((array)($state['matches'] ?? []) as $x) {
        if (($x['status'] ?? '') !== 'confirmed' || ($x['winner'] ?? null) === null) continue;
        $loser = ($x['winner'] === $x['a']) ? $x['b'] : $x['a'];
        if ($loser !== '') $elim[$loser] = true;
    }
    $state['eliminated'] = $elim;
    $state['finished'] = (te_side_alive_count($state, 'A') <= 0 || te_side_alive_count($state, 'B') <= 0);
}

/** 当前轮匹配会话（不属于当前轮返回 null） */
function team_session($state) {
    $s = $state['session'] ?? null;
    if (!is_array($s) || (int)($s['round'] ?? 0) !== te_current_round($state)) return null;
    return $s;
}

/** 本轮「已被锁定」的目标集合（已有对局的成员） */
function team_round_taken($state, $round) {
    $taken = [];
    foreach (te_round_matches($state, $round) as $x) { $taken[$x['a']] = true; $taken[$x['b']] = true; }
    return $taken;
}

/** 本轮可被挑战的目标（对方阵营在场且本轮还没对局） */
function team_free_targets($state, $round, $targetSide) {
    $taken = team_round_taken($state, $round);
    $out = [];
    foreach (te_alive_mids($state, $targetSide) as $mid) {
        if (isset($taken[$mid])) continue;
        $out[] = ['mid' => $mid, 'name' => te_member_name($state, $mid)];
    }
    return $out;
}

/* ================= 视图 ================= */

/** 场次对外展示 */
function team_match_view($state, $x) {
    $a = $x['a']; $b = $x['b'];
    $w = $x['winner'];
    return [
        'id'        => (int)$x['id'],
        'round'     => (int)$x['round'],
        'label'     => te_round_label((int)$x['round']),
        'a'         => $a, 'b' => $b,
        'aMid'      => $a, 'bMid' => $b,
        'aName'     => te_member_name($state, $a),
        'bName'     => te_member_name($state, $b),
        'aSide'     => te_side_of($state, $a),
        'bSide'     => te_side_of($state, $b),
        'status'    => $x['status'],
        'winner'    => $w,
        'winnerName'=> $w !== null ? te_member_name($state, $w) : '',
        'winnerSide'=> $w !== null ? te_side_of($state, $w) : '',
        'scoreA'    => $x['scoreA'],
        'scoreB'    => $x['scoreB'],
        'decided'   => (string)($x['decided'] ?? ''),
        'at'        => (string)($x['at'] ?? ''),
        'reportedA' => !empty($x['reports']['a']),
        'reportedB' => !empty($x['reports']['b']),
        'result'    => ($x['status'] === 'confirmed')
            ? (te_member_name($state, $x['a']) . ' ' . (int)$x['scoreA'] . ' : ' . (int)$x['scoreB'] . ' ' . te_member_name($state, $x['b']))
            : '',
    ];
}

/** 轮次概览 */
function team_round_summary($state) {
    $rounds = [];
    $byRound = [];
    foreach ((array)$state['matches'] as $x) {
        $r = (int)$x['round'];
        if (!isset($byRound[$r])) $byRound[$r] = ['total' => 0, 'done' => 0];
        $byRound[$r]['total']++;
        if ($x['status'] === 'confirmed') $byRound[$r]['done']++;
    }
    ksort($byRound);
    foreach ($byRound as $r => $c) {
        $rounds[] = [
            'round' => $r, 'label' => te_round_label($r),
            'total' => $c['total'], 'done' => $c['done'], 'pending' => $c['total'] - $c['done'],
        ];
    }
    return $rounds;
}

/** 依据登录 uid 找成员 mid */
function team_mid_by_uid($state, $uid) {
    $uid = (int)$uid;
    if ($uid <= 0) return '';
    foreach (te_all_members($state) as $mid => $m) {
        if ((int)$m['uid'] === $uid) return $mid;
    }
    return '';
}

/** uid → 昵称（显示「谁报的名」用；改名后自动跟着变，查不到返回空串） */
function team_name_by_uid($uid) {
    $uid = (int)$uid;
    if ($uid <= 0) return '';
    foreach ((array)(load_users()['users'] ?? []) as $u) {
        if ((int)($u['id'] ?? 0) === $uid) return display_user_name($u);
    }
    return '';
}

/** 完整状态视图 */
function team_state_view($state, $slug, $viewerUid = null) {
    $cur = te_current_round($state);
    $priv = te_privileged($state);
    $beatMap   = te_beat_map($state);
    $beatBoard = te_beat_board($state);
    $luRound   = te_lineup_round($state);   // 名单用于第几轮（判断「前面还有没有没打完的场次」也用它）

    $teams = [];
    foreach (['A', 'B'] as $k) {
        $members = [];
        foreach ((array)($state['teams'][$k]['members'] ?? []) as $m) {
            $mm = te_norm_member($m);
            $members[] = [
                'mid'       => $mm['mid'],
                'uid'       => (int)$mm['uid'],
                'name'      => $mm['name'],
                'alive'     => te_is_alive($state, $mm['mid']),
                'beatCount' => (int)($beatMap[$mm['mid']]['count'] ?? 0),
                // 前面轮次还有没打完的场次 → 这一轮先排不上（0 = 可以排）
                'busyRound' => te_busy_before($state, $mm['mid'], $luRound),
            ];
        }
        $teams[] = [
            'key'     => $k,
            'name'    => te_side_name($state, $k),
            'logo'    => (string)($state['teams'][$k]['logo'] ?? ''),
            'slogan'  => (string)($state['teams'][$k]['slogan'] ?? ''),
            'total'   => count($members),
            'alive'   => te_side_alive_count($state, $k),
            'out'     => count($members) - te_side_alive_count($state, $k),
            'beats'   => (int)($beatBoard['totals'][$k] ?? 0),
            'members' => $members,
        ];
    }

    $ms = [];
    foreach ((array)$state['matches'] as $x) $ms[] = team_match_view($state, $x);
    usort($ms, function ($p, $q) {
        if ($p['round'] !== $q['round']) return $p['round'] - $q['round'];
        return $p['id'] - $q['id'];
    });

    $curMatches = array_values(array_filter($ms, function ($m) use ($cur) { return $m['round'] === $cur; }));

    $me = null;
    $mid = team_mid_by_uid($state, (int)$viewerUid);
    if ($mid !== '') $me = te_player_view($state, $mid);

    /* —— 本轮匹配窗口（限时匹配 / 改选 / 谁在挑战我） —— */
    $sess = team_session($state);
    $matchInfo = null;
    $challengers = [];
    $freeTargets = [];
    if ($sess) {
        $phase = (string)($sess['phase'] ?? '');
        $picks = (array)($sess['picks'] ?? []);
        $priv = (string)($sess['privileged'] ?? '');
        $mySide = ($mid !== '') ? te_side_of($state, $mid) : '';
        $alive = ($mid !== '') && te_is_alive($state, $mid);

        $canPick = false;
        if ($phase === 'window') {
            $canPick = ($mid !== '' && $mySide === $priv && $alive);
        } elseif ($phase === 'repick') {
            $canPick = ($mid !== '' && $mySide === $priv && $alive && isset($sess['queue'][$mid]));
        }

        $matchInfo = [
            'round'          => (int)$sess['round'],
            'label'          => te_round_label((int)$sess['round']),
            'phase'          => $phase,
            'phaseText'      => $phase === 'window' ? '主匹配中（可改选）' : ($phase === 'repick' ? '补选中（先到先得）' : '匹配已结束'),
            'openedAt'       => (string)($sess['openedAt'] ?? ''),
            'deadline'       => (int)($sess['deadline'] ?? 0),
            'remainSec'      => max(0, (int)($sess['deadline'] ?? 0) - time()),
            'windowMin'      => team_cfg($state, 'windowMin'),
            'repickMin'      => team_cfg($state, 'repickMin'),
            'publicPick'     => team_cfg($state, 'publicPick'),
            'autoAssign'     => team_cfg($state, 'autoAssign'),
            'privileged'     => $priv,
            'privilegedName' => $priv !== '' ? te_side_name($state, $priv) : '',
            'queueCount'     => count((array)($sess['queue'] ?? [])),
            'pickCount'      => count($picks),
            'myMid'          => ($mySide === $priv) ? $mid : '',
            'myPick'         => ($mid !== '' && isset($picks[$mid])) ? (string)$picks[$mid] : '',
            'myPickName'     => ($mid !== '' && isset($picks[$mid])) ? te_member_name($state, (string)$picks[$mid]) : '',
            'iCanPick'       => $canPick,
            'iInQueue'       => ($mid !== '' && isset($sess['queue'][$mid])),
            'settledAt'      => (string)($sess['settledAt'] ?? ''),
            'closedAt'       => (string)($sess['closedAt'] ?? ''),
            'log'            => array_slice((array)($sess['log'] ?? []), 0, 60),
        ];

        if (team_cfg($state, 'publicPick')) {
            $group = [];
            foreach ($picks as $ch => $tg) {
                $group[(string)$tg][] = ['mid' => (string)$ch, 'name' => te_member_name($state, (string)$ch)];
            }
            foreach ($group as $tg => $list) {
                $challengers[] = [
                    'targetMid'  => $tg,
                    'targetName' => te_member_name($state, $tg),
                    'count'      => count($list),
                    'list'       => $list,
                ];
            }
            usort($challengers, function ($a, $b) {
                if ($a['count'] !== $b['count']) return $b['count'] - $a['count'];
                return strcmp($a['targetName'], $b['targetName']);
            });
        }

        if ($canPick && $priv !== '') {
            $freeTargets = team_free_targets($state, (int)$sess['round'], te_other_side($priv));
        }
    }

    /* 本轮没有场次时的提示（避免主办方一脸懵） */
    $roundWarn = '';
    if (!$curMatches && !te_is_finished($state) && (int)($state['round'] ?? 0) >= 1) {
        if ($sess === null) {
            $roundWarn = (te_privileged($state) === null)
                ? '本轮双方人数相等，无单挑权：请主办方点「本轮自动配对」'
                : '本轮匹配尚未开启，稍后刷新即可';
        } elseif ((string)($sess['phase'] ?? '') === 'done') {
            $roundWarn = '本轮暂无对阵：单挑权方未指定任何对手。主办方可点「本轮自动配对」或手动指定对阵。';
        } else {
            $roundWarn = '本轮匹配进行中，尚未产生对阵（窗口结束后自动结算）';
        }
    }

    /* —— 出战名单（点兵点将 / 自告奋勇）：谁进名单谁上场，没进名单的在场选手本轮轮空 —— */
    $luRound = te_lineup_round($state);
    $lu      = te_lineup($state);
    $mySide  = ($mid !== '') ? te_side_of($state, $mid) : '';
    $meAlive = ($mid !== '' && te_is_alive($state, $mid));
    $isAdm   = is_admin();
    $luList  = ['A' => [], 'B' => []];
    $luReady = te_lineup_ready($state, $luRound);      // 名单里「前面都打完、这一轮能上」的人
    foreach (['A', 'B'] as $k) {
        foreach ($lu[$k] as $one) {
            $m2   = te_member($state, $one['mid']);
            $pend = te_member_round_match($state, $one['mid'], $cur);
            $busy = te_busy_before($state, $one['mid'], $luRound);
            $luList[$k][] = [
                'mid'          => $one['mid'],
                'name'         => $m2 ? $m2['name'] : $one['mid'],
                'uid'          => $m2 ? (int)$m2['uid'] : 0,
                'byName'       => team_name_by_uid($one['by']),
                'at'           => (string)$one['at'],
                'isMe'         => ($mid !== '' && $mid === $one['mid']),
                // 他本轮还有一场没打完（只是提示，不影响报名）
                'pendingMatch' => ($pend && (string)($pend['status'] ?? '') !== 'confirmed') ? (int)$pend['id'] : 0,
                // 前面轮次还有没打完的 → 生成对阵时会先跳过（打完自动算进来）
                'busyRound'    => $busy,
                'ready'        => ($busy === 0),
                'canRemove'    => ($isAdm || ($mid !== '' && ($mid === $one['mid'] || $mySide === $k))),
            ];
        }
    }
    $luLog = [];
    foreach (array_slice(array_reverse($lu['log']), 0, 12) as $g) {
        $luLog[] = [
            'name'   => (string)($g['name'] ?? ''),
            'side'   => (string)($g['side'] ?? ''),
            'act'    => (string)($g['act'] ?? ''),
            'byName' => (string)($g['byName'] ?? ''),
            'at'     => (string)($g['at'] ?? ''),
        ];
    }
    $lineup = [
        'round'      => $luRound,
        'label'      => te_round_label($luRound),
        'curRound'   => $cur,
        'curLabel'   => te_round_label($cur),
        'curTotal'   => count(te_round_matches($state, $cur)),
        'curPending' => te_round_pending_count($state, $cur),
        'counts'     => ['A' => count($lu['A']), 'B' => count($lu['B'])],
        // ready = 前面轮次都打完、这一轮真能上场的人（生成对阵只看这个）
        'ready'      => ['A' => count($luReady['A']), 'B' => count($luReady['B'])],
        'busyTotal'  => count($luReady['busy']),
        'willPairs'  => min(count($luReady['A']), count($luReady['B'])),
        'A'          => $luList['A'],
        'B'          => $luList['B'],
        'log'        => $luLog,
        'viewer'     => [
            'uid'   => (int)$viewerUid,
            'mid'   => $mid,
            'side'  => $mySide,
            'alive' => $meAlive,
            'admin' => $isAdm,
            // 「帮队友报名」的权限：本队在场选手之间可互相报名，主办方两队都能点
            'canNominate' => [
                'A' => ($isAdm || ($mySide === 'A' && $meAlive)),
                'B' => ($isAdm || ($mySide === 'B' && $meAlive)),
            ],
        ],
    ];

    /* 胜方：优先按「一方全员出局」判定；双方都还有人时，用结算时按剩余人数记录的 settleWinner */
    $wsFinal = te_winner_side($state);
    if ($wsFinal === null && !empty($state['settleWinner'])) $wsFinal = (string)$state['settleWinner'];

    return [
        'team'         => true,
        'slug'         => $slug,
        'eventName'    => event_display_name($slug),
        'status'       => (string)($state['status'] ?? 'setup'),
        'finished'     => te_is_finished($state),
        'winnerSide'   => $wsFinal,
        'winnerName'   => $wsFinal ? te_side_name($state, $wsFinal) : '',
        'bestOf'       => (int)($state['bestOf'] ?? 3),
        'firstTo'      => (int)ceil(((int)($state['bestOf'] ?? 3)) / 2),
        'reportMode'   => team_report_mode($slug),   // winner = 仅胜者上报（上报即生效）
        'round'        => (int)($state['round'] ?? 0),
        'currentRound' => $cur,
        'roundLabel'   => te_round_label($cur),
        'privileged'   => $priv,
        'privilegedName' => $priv ? te_side_name($state, $priv) : '',
        'teams'        => $teams,
        'rounds'       => team_round_summary($state),
        'matches'      => $ms,
        'roundMatches' => $curMatches,
        'me'           => $me,
        'match'        => $matchInfo,
        'challengers'  => $challengers,
        'freeTargets'  => $freeTargets,
        'roundWarn'    => $roundWarn,
        'beats'        => $beatBoard,     // 击败榜：每人「已击败的对手数」+ 击败明细 + 两队合计
        'lineup'       => $lineup,        // 出战名单：点兵点将 / 自告奋勇
        'updated'      => (string)($state['updated'] ?? ''),
    ];
}

/* ================= 分发 ================= */

$action = isset($_GET['action']) ? trim((string)$_GET['action']) : '';
$method = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' ? 'POST' : 'GET';
$body = [];
if ($method === 'POST') {
    $body = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($body)) $body = $_POST;
}

/** 从 GET 或 body 里取赛事 slug */
function req_slug($body) {
    $slug = clean_str($_GET['e'] ?? ($body['e'] ?? ($body['slug'] ?? '')), 40);
    if ($slug === '' || !slug_ok($slug)) err('缺少有效的赛事标识（e）');
    return $slug;
}

/* ---------- 算法自测（主办方排障用） ---------- */
if ($action === 'selftest') {
    need_admin();
    $r = te_self_test();
    ok(['pass' => $r['pass'], 'cases' => $r['cases']]);
}

/* ---------- 公开：state ---------- */
if ($action === 'state' && $method === 'GET') {
    $slug = req_slug([]);
    $state = team_open($slug);   // 顺带按服务器时间推进匹配窗口（到点自动结算）
    if ($state === null) {
        ok(['team' => false, 'slug' => $slug, 'eventName' => event_display_name($slug)]);
    }
    ok(team_state_view($state, $slug, logged_uid()));
}

/* ---------- 公开：search（按昵称 / 战网 ID 查对手） ---------- */
if ($action === 'search' && $method === 'GET') {
    $slug = req_slug([]);
    $q = clean_str($_GET['q'] ?? '', 40);
    $state = team_open($slug);
    if ($state === null) ok(['team' => false, 'slug' => $slug, 'results' => []]);
    if ($q === '') err('请输入昵称或战网 ID');

    $hits = te_search($state, $q, 20);
    $results = [];
    foreach ($hits as $h) {
        $pv = te_player_view($state, $h['mid']);
        $results[] = [
            'mid'       => $h['mid'],
            'name'      => $h['name'],
            'side'      => $h['side'],
            'sideName'  => $h['sideName'],
            'alive'     => $h['alive'],
            'round'     => $pv ? $pv['round'] : 0,
            'roundLabel'=> $pv ? te_round_label($pv['round']) : '',
            'opponents' => $pv ? $pv['opponents'] : [],
            'recent'    => $pv ? array_slice($pv['matches'], -6) : [],
        ];
    }
    ok([
        'team'         => true,
        'slug'         => $slug,
        'eventName'    => event_display_name($slug),
        'query'        => $q,
        'currentRound' => te_current_round($state),
        'roundLabel'   => te_round_label(te_current_round($state)),
        'results'      => $results,
    ]);
}

/* ---------- 主办方：roster（本赛事已通过审核的报名名单，供「加入阵营」自动补全） ---------- */
if ($action === 'roster' && $method === 'GET') {
    need_admin();
    $slug = req_slug([]);
    if ($slug === '') err('缺少赛事标识');
    $state = team_load($slug);
    $joined = [];       // uid => 已所在阵营名（用于标出「已在名单里」）
    if ($state !== null) {
        foreach (te_all_members($state) as $mid => $m) {
            if ((int)$m['uid'] > 0) $joined[(int)$m['uid']] = te_side_name($state, $m['side']);
        }
    }
    $pl = json_read(team_dir($slug) . '/players.json', ['list' => []]);
    $out = [];
    foreach ((array)($pl['list'] ?? []) as $p) {
        if (($p['status'] ?? '') !== 'approved') continue;
        $bt = trim((string)($p['battletag'] ?? ''));
        if ($bt === '') continue;
        $uid = (int)($p['uid'] ?? 0);
        $out[] = [
            'uid'    => $uid,
            'name'   => $bt,
            'team'   => strtoupper((string)($p['team'] ?? '')),
            'joined' => isset($joined[$uid]) ? $joined[$uid] : '',
        ];
    }
    ok(['slug' => $slug, 'count' => count($out), 'roster' => $out]);
}

/* ---------- 主办方：init（建队 + 生成首轮阵营战） ---------- */
if ($action === 'init' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    if (is_file(team_file($slug)) && empty($body['force'])) {
        err('该赛事已存在阵营战数据；如需重建，请重新提交并勾选/附加 force=1（此操作会清空现有对阵）');
    }
    $users = load_users();

    // 赛事配置里的阵营（event.json 的 vsTeams）→ 默认队名 / 队标
    $evCfg = json_read(team_dir($slug) . '/event.json', []);
    $vsCfg = [];
    if (isset($evCfg['vsTeams']) && is_array($evCfg['vsTeams'])) {
        foreach (array_slice($evCfg['vsTeams'], 0, 2) as $i => $t) {
            if (!is_array($t)) continue;
            $tk = strtoupper(trim((string)($t['key'] ?? '')));
            if ($tk !== 'A' && $tk !== 'B') $tk = ($i === 0) ? 'A' : 'B';
            $vsCfg[$tk] = [
                'name'   => trim((string)($t['name'] ?? '')) ?: ($tk === 'A' ? '雾都' : '啤酒屋'),
                'logo'   => trim((string)($t['logo'] ?? '')),
                'slogan' => trim((string)($t['slogan'] ?? '')),
            ];
        }
    }
    $nameA = clean_str($body['nameA'] ?? ($vsCfg['A']['name'] ?? '雾都'), 20) ?: ($vsCfg['A']['name'] ?? '雾都');
    $nameB = clean_str($body['nameB'] ?? ($vsCfg['B']['name'] ?? '啤酒屋'), 20) ?: ($vsCfg['B']['name'] ?? '啤酒屋');
    $rawA = team_split_names($body['listA'] ?? ($body['teamA'] ?? []));
    $rawB = team_split_names($body['listB'] ?? ($body['teamB'] ?? []));

    // 两队名单都为空 + fromPlayers：取本赛事已通过审核的报名选手
    //   · 报名时选了战队的（team=A/B）→ 直接按所选战队编入对应阵营；
    //   · 未选战队的（老数据）→ 剩余人员平均补进人少的一队。
    if (!$rawA && !$rawB && !empty($body['fromPlayers'])) {
        $pl = json_read(team_dir($slug) . '/players.json', ['list' => []]);
        $intoA = [];
        $intoB = [];
        $noTeam = [];
        foreach (($pl['list'] ?? []) as $p) {
            if (($p['status'] ?? '') !== 'approved') continue;
            $uid = (int)($p['uid'] ?? 0);
            $u = null;
            foreach ($users['users'] as $x) { if ((int)$x['id'] === $uid) { $u = $x; break; } }
            $name = trim((string)($p['battletag'] ?? ''));
            if ($name === '' && $u) $name = display_user_name($u);
            if ($name === '') continue;
            $item = ['uid' => $uid > 0 ? $uid : team_resolve_uid($users, $name), 'name' => $name];
            $tk = strtoupper((string)($p['team'] ?? ''));
            if ($tk === 'A') $intoA[] = $item;
            elseif ($tk === 'B') $intoB[] = $item;
            else $noTeam[] = $item;
        }
        if (count($intoA) + count($intoB) + count($noTeam) < 2) {
            err('该赛事没有足够的已通过报名选手，请先在赛事中心完成报名审核，或手动填写两队名单');
        }
        // 未选战队的人员：优先补给人数少的阵营，使两队尽量均等
        foreach ($noTeam as $item) {
            if (count($intoA) <= count($intoB)) $intoA[] = $item;
            else $intoB[] = $item;
        }
        // 若某一队为空（所有人都选了同一队），则把多的一方对半拆开，保证两队都能成军
        if (!$intoA || !$intoB) {
            $all = array_merge($intoA, $intoB);
            $half = (int)ceil(count($all) / 2);
            $intoA = array_slice($all, 0, $half);
            $intoB = array_slice($all, $half);
        }
        $rawA = $intoA;
        $rawB = $intoB;
    }

    $listA = team_build_members($rawA, $users);
    $listB = team_build_members($rawB, $users);
    if (!$listA || !$listB) err('两队名单均不能为空');

    $bestOf = (int)($body['bestOf'] ?? 3);
    if (!in_array($bestOf, [1, 3, 5, 7], true)) $bestOf = 3;

    // 同一账号不能同时属于两队：从后一队剔除重复项，并在结果里提示（不阻断建队）
    $midA = [];
    foreach ($listA as $m) $midA[$m['mid']] = true;
    $dups = [];
    $keepB = [];
    foreach ($listB as $m) {
        if (isset($midA[$m['mid']])) { $dups[] = $m['name']; continue; }
        $keepB[] = $m;
    }
    $listB = $keepB;
    if (!$listA || !$listB) {
        err('两队名单存在重复账号，剔除后至少有一队为空，请检查两队名单（同一选手只能加入一队）');
    }
    $dupNote = $dups ? '（已自动剔除同时出现在两队的人员：' . implode('、', array_slice($dups, 0, 5))
        . (count($dups) > 5 ? ' 等 ' . count($dups) . ' 人' : '') . '）' : '';

    $state = te_make_state($listA, $listB, $nameA, $nameB);
    // 队标 / 口号（来自 event.json 的 vsTeams，也可由请求体覆盖）
    foreach (['A', 'B'] as $k) {
        $logo = trim((string)($body['logo' . $k] ?? ($vsCfg[$k]['logo'] ?? '')));
        $slogan = trim((string)($body['slogan' . $k] ?? ($vsCfg[$k]['slogan'] ?? '')));
        if ($logo !== '' && !preg_match('#^(https?://|/|img/|images/)#i', $logo)) $logo = '';
        $state['teams'][$k]['logo'] = $logo;
        $state['teams'][$k]['slogan'] = mb_substr($slogan, 0, 40);
    }
    $state['bestOf'] = $bestOf;
    // 匹配窗口参数（可后台调整）：主匹配时长 / 补选时长 / 挑战关系是否公开
    $state['config'] = [
        'windowMin'  => max(1, min(720, (int)($body['windowMin'] ?? 60))),
        'repickMin'  => max(1, min(720, (int)($body['repickMin'] ?? 30))),
        'publicPick' => array_key_exists('publicPick', $body) ? !empty($body['publicPick']) : true,
        'autoAssign' => array_key_exists('autoAssign', $body) ? !empty($body['autoAssign']) : true,
    ];
    $state['status'] = 'setup';
    $state['finished'] = false;
    $state['eliminated'] = [];
    $state['matches'] = [];
    $state['seq'] = 0;

    // 首轮：双方全员互相交战 → 随机一一配对
    $seed = (int)($body['seed'] ?? 0);
    $state['seed'] = $seed ?: random_int(100000, 999999);
    $pairs = te_auto_pairs($state, (int)$state['seed']);
    te_make_matches($state, $pairs, 1);
    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败，请检查 data/events/' . $slug . '/ 目录写权限', 500);

    ok([
        'message' => '阵营战已建立：' . $nameA . ' ' . count($listA) . ' 人 vs ' . $nameB . ' ' . count($listB) . ' 人，首轮共 ' . count($pairs) . ' 场' . $dupNote,
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 主办方：auto_pair（人数相等 / 需要自动配对时） ---------- */
if ($action === 'auto_pair' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战，请先调用 init');
    if (te_is_finished($state)) err('赛事已结束');
    $cur = te_current_round($state);
    if (te_round_exists($state, $cur) && !empty($body['force']) === false && te_round_pending_count($state, $cur) > 0) {
        err('第 ' . $cur . ' 轮已存在未完成的场次，不能重复配对（如需重排请附加 force=1）');
    }
    // 自动配对会直接生成对阵，本轮匹配窗口随之结束
    if (isset($state['session']) && (int)($state['session']['round'] ?? 0) === $cur) {
        $state['session']['phase'] = 'done';
        $state['session']['picks'] = [];
        $state['session']['queue'] = [];
        $state['session']['deadline'] = 0;
        $state['session']['closedAt'] = date('Y-m-d H:i:s');
    }
    $pairs = te_auto_pairs($state, random_int(100000, 999999));
    if (!$pairs) err('没有可配对的选手');
    te_make_matches($state, $pairs, $cur);
    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok([
        'message' => '第 ' . $cur . ' 轮已自动配对 ' . count($pairs) . ' 场',
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ================= 出战名单（点兵点将 / 自告奋勇） =================
 *   谁进名单谁上场（两队各自凑人，人数不等时以少的一方为准），
 *   没进名单的在场选手本轮轮空 —— 不淘汰、不算输。
 *   本轮还没生成对阵 → 名单用于本轮；本轮已有对阵 → 名单先攒着当下一轮预备
 *   （这样「已经打完自己那场的人」可以提前报名，本轮一结束就能开下一轮）。
 *   权限：本人可报名 / 撤回；同队在场选手之间可互相报名；主办方两队都能点。
 */

/* ---------- 报名 / 撤回 / 点兵点将 ---------- */
if ($action === 'lineup' && $method === 'POST') {
    $uid   = need_login();
    $slug  = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战');
    if (te_is_finished($state)) err('赛事已结束，无法再调整出战名单');

    $act = clean_str((string)($body['act'] ?? 'add'), 10);
    if (!in_array($act, ['add', 'del'], true)) err('未知操作');
    $mid = clean_str((string)($body['mid'] ?? ''), 60);
    if ($mid === '') err('缺少选手标识');
    $side = te_side_of($state, $mid);
    if ($side === '') err('找不到这名选手，请刷新页面后重试');
    $nm = te_member_name($state, $mid);

    $isAdm     = is_admin();
    $viewerMid = team_mid_by_uid($state, $uid);
    if (!$isAdm) {
        if ($viewerMid === '') err('你的账号不在本赛事阵营名单中，请联系主办方');
        if (!te_is_alive($state, $viewerMid)) err('你已被淘汰，不能再调整出战名单');
        if (te_side_of($state, $viewerMid) !== $side) {
            err('只能为本阵营（' . te_side_name($state, te_side_of($state, $viewerMid)) . '）的选手报名');
        }
    }

    if (!isset($state['lineup']) || !is_array($state['lineup'])) $state['lineup'] = ['A' => [], 'B' => [], 'log' => []];
    if (!isset($state['lineup'][$side]) || !is_array($state['lineup'][$side])) $state['lineup'][$side] = [];
    if (!isset($state['lineup']['log']) || !is_array($state['lineup']['log'])) $state['lineup']['log'] = [];

    $luRound = te_lineup_round($state);
    $logRow  = function ($what) use ($mid, $nm, $side, $uid) {
        return ['mid' => $mid, 'name' => $nm, 'side' => $side, 'act' => $what,
                'by' => $uid, 'byName' => team_name_by_uid($uid), 'at' => date('Y-m-d H:i:s')];
    };

    if ($act === 'del') {
        $kept = [];
        $hit  = false;
        foreach ($state['lineup'][$side] as $one) {
            $m1 = is_array($one) ? (string)($one['mid'] ?? '') : (string)$one;
            if ($m1 === $mid) { $hit = true; continue; }
            $kept[] = $one;
        }
        if (!$hit) err('「' . $nm . '」本来就不在第 ' . $luRound . ' 轮的出战名单里');
        $state['lineup'][$side] = $kept;
        $state['lineup']['log'][] = $logRow('del');
        if (!team_save($slug, $state)) err('保存失败', 500);
        ok([
            'message' => '已把「' . $nm . '」移出第 ' . $luRound . ' 轮出战名单',
            'state'   => team_state_view($state, $slug, $uid),
        ]);
    }

    if (!te_is_alive($state, $mid)) err('「' . $nm . '」已被淘汰，不能加入出战名单');
    if (te_lineup_has($state, $mid)) {          // 已在名单里 → 幂等，不重复写入
        ok([
            'message' => '「' . $nm . '」已经在第 ' . $luRound . ' 轮出战名单里了',
            'state'   => team_state_view($state, $slug, $uid),
        ]);
    }
    $state['lineup'][$side][] = ['mid' => $mid, 'by' => $uid, 'at' => date('Y-m-d H:i:s')];
    $state['lineup']['log'][] = $logRow('add');
    if (count($state['lineup']['log']) > 120) $state['lineup']['log'] = array_slice($state['lineup']['log'], -120);
    if (!team_save($slug, $state)) err('保存失败', 500);

    $lu = te_lineup($state);
    $busy = te_busy_before($state, $mid, $luRound);
    ok([
        'message' => '「' . $nm . '」已加入第 ' . $luRound . ' 轮出战名单（当前 '
            . te_side_name($state, 'A') . ' ' . count($lu['A']) . ' 人 vs '
            . te_side_name($state, 'B') . ' ' . count($lu['B']) . ' 人）'
            . ($busy > 0
                ? '。注意：他' . te_round_label($busy) . '还没打完，生成对阵时会先跳过（打完自动算进来）'
                : ''),
        'state'   => team_state_view($state, $slug, $uid),
    ]);
}

/* ---------- 主办方：按出战名单生成对阵（lineup_pairs） ---------- */
if ($action === 'lineup_pairs' && $method === 'POST') {
    need_admin();
    $slug  = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战');
    if (te_is_finished($state)) err('赛事已结束');
    $lu = te_lineup($state);
    if (!$lu['A'] || !$lu['B']) {
        err('两队都要至少 1 人报名才能生成对阵（当前 ' . te_side_name($state, 'A') . ' ' . count($lu['A']) . ' 人 / '
            . te_side_name($state, 'B') . ' ' . count($lu['B']) . ' 人）');
    }
    $cur   = te_current_round($state);
    $round = te_lineup_round($state);

    /* 只排「前面轮次都打完」的人：前面还有没打完的场次，说明他还没确定晋级 ——
       万一输掉会被淘汰，把他排进这一轮这一场就白排了。剩下的先跳过，他们打完自动算进来。 */
    $ready = te_lineup_ready($state, $round);
    $busyN = count($ready['busy']);
    $busyTxt = '';
    if ($busyN > 0) {
        $bn = [];
        foreach (array_keys($ready['busy']) as $bm) $bn[] = te_member_name($state, $bm);
        $busyTxt = '；另有 ' . $busyN . ' 人前面轮次还没打完，这次先跳过（' . implode('、', array_slice($bn, 0, 3))
            . ($busyN > 3 ? ' 等' : '') . '）—— 他们仍留在名单里排队，打完自动算进来';
    }
    if (!$ready['A'] || !$ready['B']) {
        $side0 = $ready['A'] ? 'B' : 'A';
        err('暂时没法生成：' . te_side_name($state, $side0) . ' 这边报名的 ' . count($lu[$side0])
            . ' 人里，还没有「前面轮次都打完」的人'
            . ($busyN > 0 ? '（有 ' . $busyN . ' 人卡在前面的轮次）' : '')
            . ' —— 等他们那几场出结果后再点一次');
    }

    // 按名单生成对阵＝本轮人选已定，挑战 / 抽签窗口随之关闭（避免两套机制打架）
    if (isset($state['session']) && (int)($state['session']['round'] ?? 0) === $cur) {
        $state['session']['phase']    = 'done';
        $state['session']['picks']    = [];
        $state['session']['queue']    = [];
        $state['session']['deadline'] = 0;
        $state['session']['closedAt'] = date('Y-m-d H:i:s');
    }

    $skipped = null;
    $pairs = te_lineup_pairs($state, random_int(100000, 999999), $round, $skipped);
    if (!$pairs) err('名单里没有可配对的人');
    $wa = count($ready['A']);
    $wb = count($ready['B']);
    te_make_matches($state, $pairs, $round);
    /* 名单已被消费 → 清空，下一轮重新报名 / 点名（变更日志保留）。
       但这次「因为前面轮次没打完被跳过」的人留在名单里排队：他们打完那一刻就算进来，
       不用重新报名（已淘汰 / 已换队的仍会被 te_lineup 自动剔除）。 */
    $keep = ['A' => [], 'B' => []];
    foreach (['A', 'B'] as $k) {
        foreach ($lu[$k] as $one) {
            if (!isset($skipped[$one['mid']])) continue;
            $keep[$k][] = ['mid' => $one['mid'], 'by' => (int)$one['by'], 'at' => (string)$one['at']];
        }
    }
    $state['lineup'] = ['A' => $keep['A'], 'B' => $keep['B'],
                        'log' => array_slice((array)($state['lineup']['log'] ?? []), -120)];
    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);

    $bye = ($wa > $wb) ? ['A', $wa - $wb] : (($wb > $wa) ? ['B', $wb - $wa] : ['', 0]);
    ok([
        'message' => '第 ' . $round . ' 轮已按出战名单生成 ' . count($pairs) . ' 场（'
            . te_side_name($state, 'A') . ' ' . $wa . ' 人 / ' . te_side_name($state, 'B') . ' ' . $wb . ' 人）'
            . ($bye[1] > 0 ? '；' . te_side_name($state, $bye[0]) . ' 多出的 ' . $bye[1] . ' 人本轮轮空' : '')
            . $busyTxt
            . '。这 ' . count($pairs) . ' 场现在就能开打：两边在「我的对战」上报比分即可（不用等前面的轮次结束）。'
            . '名单已重新开放，可以继续报名。',
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 主办方：member_add（开赛后给某个阵营补人） ----------
 * 场景：报名截止后有人补报 / 主办方当时漏审了一条报名，现在要把他补进阵营。
 * 默认「本轮轮空、下一轮起正常参与（点人 / 自动配对）」—— 不动已有对阵；
 * 传 pairNow=1 时额外尝试本轮立刻给他配一场（随机配一名对方阵营「本轮还没对局」的在场选手，配不到就轮空）。
 */
if ($action === 'member_add' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战，请先建队');
    if (te_is_finished($state)) err('赛事已结束，不能再补人');

    $side = strtoupper(trim((string)($body['side'] ?? '')));
    if ($side !== 'A' && $side !== 'B') err('请指定加入哪一方（side=A / side=B）');
    $name = clean_str(trim((string)($body['name'] ?? '')), 40);
    if ($name === '') err('请填写选手昵称或战网 ID');

    $users = load_users();
    $uid = (int)($body['uid'] ?? 0);
    $useName = $name;
    /* 先按「本赛事报名名单」解析：只输入名字的一部分时，唯一命中就自动补成完整战网 ID 并带上账号 uid，
       这样他登录后能自己看到对局、自己上报（没关联账号的人只能由主办方判定）。 */
    if ($uid <= 0) {
        $reg = team_find_registrant($slug, $name);
        if ($reg && !empty($reg['ambiguous'])) {
            err('「' . $name . '」在报名名单里匹配到多人，请把战网 ID 写完整：' . implode('、', $reg['ambiguous']));
        }
        if ($reg) { $useName = $reg['name']; $uid = (int)$reg['uid']; }
    }
    $one = team_build_members([['name' => $useName, 'uid' => $uid]], $users);
    if (!$one) err('无法解析该选手，请检查昵称 / 战网 ID');
    $m = $one[0];

    /* 重名 / 同账号 已在名单里 → 直接挡掉，避免一个人在两队各有一个身份 */
    foreach (te_all_members($state) as $mid => $mm) {
        if ($mid === $m['mid']) err('「' . $m['name'] . '」已经在阵营名单里了（' . te_side_name($state, $mm['side']) . '）');
        if ($m['uid'] > 0 && (int)$mm['uid'] === (int)$m['uid']) {
            err('同一账号已在「' . te_side_name($state, $mm['side']) . '」阵营里（' . te_member_name($state, $mid) . '）');
        }
    }
    /* mid 撞车（同名不同人）时加序号，与建队时的规则一致 */
    $mids = te_all_members($state);
    if (isset($mids[$m['mid']])) {
        $i = 2;
        while (isset($mids[$m['mid'] . '#' . $i])) $i++;
        $m['mid'] = $m['mid'] . '#' . $i;
    }

    $state['teams'][$side]['members'][] = $m;

    /* 可选：本轮立刻给他排一场 */
    $pairNote = '';
    $cur = te_current_round($state);
    if (!empty($body['pairNow']) && !empty($state['matches'])) {
        $taken = team_round_taken($state, $cur);
        $free = [];
        foreach (te_alive_mids($state, te_other_side($side)) as $om) {
            if (!isset($taken[$om])) $free[] = $om;
        }
        if ($free) {
            $pick = $free[random_int(0, count($free) - 1)];
            te_make_matches($state, [[$m['mid'], $pick]], $cur);
            $pairNote = '，并已为他安排 ' . te_round_label($cur) . '：' . $m['name'] . ' vs ' . te_member_name($state, $pick);
        } else {
            $pairNote = '，但对方阵营' . te_round_label($cur) . '已无空闲选手，他本轮轮空';
        }
    } else {
        $pairNote = '，本轮不安排对手（轮空）—— 下一轮起正常参与单挑 / 自动配对';
    }

    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok([
        'message' => '已把「' . $m['name'] . '」加入『' . te_side_name($state, $side) . '』阵营（该阵营现 '
            . te_side_alive_count($state, $side) . ' 人在场）' . $pairNote
            . '。' . ($m['uid'] > 0
                ? '已关联站内账号（uid ' . $m['uid'] . '）：他能自己登录「我的对战」看对手并上报比分。'
                : '⚠ 没关联到站内账号：他登录后看不到自己的对局、也不能自己上报，需由你在对阵卡片上直接判定胜负。'),
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 主办方：member_remove（把一个选手移出阵营） ----------
 * · 他未结束的对局 → 判对手「轮空晋级」（不动已确认的历史场次）；
 * · 同时清掉他的淘汰标记与当前轮匹配意向，避免残留；
 * · 想加回来用 member_add 即可（历史场次不受影响）。
 */
if ($action === 'member_remove' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战');

    $mid = trim((string)($body['mid'] ?? ''));
    if ($mid === '') err('请指定要移出的选手');
    $side = te_side_of($state, $mid);
    if ($side === '') err('该选手不在阵营名单里');
    $nm = te_member_name($state, $mid);

    /* 他还没开打的对局直接作废（删掉那一场）——
       本引擎里「本轮没有对局」就等于轮空，对手自动轮空、下一轮起正常参与；
       已确认 / 争议中的历史场次一律保留不动。 */
    $keptMs = [];
    $dropCount = 0;
    foreach ((array)$state['matches'] as $x) {
        if ($x['a'] !== $mid && $x['b'] !== $mid) { $keptMs[] = $x; continue; }
        if (in_array((string)$x['status'], ['confirmed', 'disputed'], true)) { $keptMs[] = $x; continue; }
        $dropCount++;
    }
    $state['matches'] = $keptMs;

    $kept = [];
    foreach ((array)($state['teams'][$side]['members'] ?? []) as $mm) {
        $mm = te_norm_member($mm);
        if ($mm['mid'] === $mid) continue;
        $kept[] = $mm;
    }
    $state['teams'][$side]['members'] = $kept;
    unset($state['eliminated'][$mid]);
    if (isset($state['session']) && is_array($state['session'])) {
        unset($state['session']['picks'][$mid]);
        unset($state['session']['queue'][$mid]);
        if (isset($state['session']['log']) && is_array($state['session']['log'])) {
            $state['session']['log'] = array_values(array_filter($state['session']['log'], function ($g) use ($mid) {
                if ((string)($g['winner'] ?? '') === $mid) return false;
                foreach ((array)($g['challengers'] ?? []) as $c2) {
                    if (is_array($c2) && (string)($c2['mid'] ?? '') === $mid) return false;
                }
                return true;
            }));
        }
    }

    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok([
        'message' => '已把「' . $nm . '」移出『' . te_side_name($state, $side) . '』阵营'
            . ($dropCount ? '，他 ' . $dropCount . ' 场未开打的对局已作废（对手本轮轮空）' : '')
            . '；已确认的历史场次不受影响，需要时可用「阵营名单调整 → 加入阵营」把他加回来',
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 主办方：settle_window（提前结算主匹配窗口，立即抽签） ---------- */
if ($action === 'settle_window' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战');
    $sess = team_session($state);
    if ($sess === null) err('当前轮没有进行中的匹配窗口');
    if ((string)$sess['phase'] !== 'window') err('当前不在主匹配阶段');
    $round = (int)$sess['round'];
    team_settle_window($state, time());
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok([
        'message' => '已提前结算主匹配：本轮共生成 ' . count(te_round_matches($state, $round)) . ' 场'
            . (count((array)($state['session']['queue'] ?? [])) ? '，仍有 ' . count((array)$state['session']['queue']) . ' 人待补选' : ''),
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 主办方：end_repick（提前结束补选，未匹配者本轮轮空） ---------- */
if ($action === 'end_repick' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战');
    $sess = team_session($state);
    if ($sess === null) err('当前轮没有进行中的匹配窗口');
    if ((string)$sess['phase'] !== 'repick') err('当前不在补选阶段');
    team_finish_repick($state, time());
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok(['message' => '已结束本轮补选，未匹配的选手本轮轮空', 'state' => team_state_view($state, $slug, logged_uid())]);
}

/* ---------- 主办方：set_config（调整匹配窗口参数） ---------- */
if ($action === 'set_config' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_load($slug);
    if ($state === null) err('尚未建立阵营战');
    $c = team_cfg($state);
    if (array_key_exists('windowMin', $body))  $c['windowMin']  = max(1, min(720, (int)$body['windowMin']));
    if (array_key_exists('repickMin', $body))  $c['repickMin']  = max(1, min(720, (int)$body['repickMin']));
    if (array_key_exists('publicPick', $body)) $c['publicPick'] = !empty($body['publicPick']);
    if (array_key_exists('autoAssign', $body)) $c['autoAssign'] = !empty($body['autoAssign']);
    $state['config'] = $c;
    // 正在进行的窗口按新时长同步
    if (isset($state['session']) && is_array($state['session'])
        && (int)($state['session']['round'] ?? 0) === te_current_round($state)) {
        $ph = (string)($state['session']['phase'] ?? '');
        if ($ph === 'window') $state['session']['deadline'] = (int)($state['session']['openedTs'] ?? time()) + $c['windowMin'] * 60;
        if ($ph === 'repick') $state['session']['deadline'] = time() + $c['repickMin'] * 60;
    }
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok([
        'message' => '参数已更新：主匹配 ' . $c['windowMin'] . ' 分钟 · 补选 ' . $c['repickMin']
            . ' 分钟 · 挑战关系' . ($c['publicPick'] ? '公开' : '不公开'),
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 主办方：force_match（手动直接指定一场对阵，忽略窗口） ---------- */
if ($action === 'force_match' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战');
    if (te_is_finished($state)) err('赛事已结束');
    $cur = te_current_round($state);
    /* 排到哪一轮：默认当前轮（兼容旧用法）；也可以显式排到下一轮 ——
       第 1 轮通常已经把两队所有人都排满了，想提前约下一轮的对手就得指定轮次。 */
    $round = (int)($body['round'] ?? 0);
    if ($round <= 0) $round = $cur;
    if ($round < $cur) err('不能排到已经打完的轮次');
    if ($round > 512) err('轮次不合法');

    $ch = clean_str((string)($body['challenger'] ?? ''), 60);
    $tg = clean_str((string)($body['target'] ?? ''), 60);
    if ($ch === '' || $tg === '' || $ch === $tg) err('请指定挑战者与目标');
    $sc = te_side_of($state, $ch);
    $st = te_side_of($state, $tg);
    if ($sc === '' || $st === '') err('成员不存在');
    if ($sc === $st) err('必须跨阵营配对');
    if (!te_is_alive($state, $ch) || !te_is_alive($state, $tg)) err('已淘汰的选手不能安排对局');

    $taken = team_round_taken($state, $round);
    if (isset($taken[$ch])) err('「' . te_member_name($state, $ch) . '」' . te_round_label($round) . '已有对局'
        . ($round === $cur ? '（如果是要排下一轮，请把左边「排到哪一轮」切到下一轮）' : ''));
    if (isset($taken[$tg])) err('「' . te_member_name($state, $tg) . '」' . te_round_label($round) . '已有对局'
        . ($round === $cur ? '（如果是要排下一轮，请把左边「排到哪一轮」切到下一轮）' : ''));

    /* 排到后面的轮次时，前面还没打完的人不能排（和「出战名单」同一条规则：
       他可能输掉被淘汰，这一场就白排了） */
    if ($round > $cur) {
        foreach ([$ch, $tg] as $mid) {
            $busy = te_busy_before($state, $mid, $round);
            if ($busy > 0) {
                err('「' . te_member_name($state, $mid) . '」' . te_round_label($busy) . '还没打完，现在排进'
                    . te_round_label($round) . '的话他可能被淘汰 —— 等他那场出结果再排（或改用「出战名单」自动排）');
            }
        }
    }

    te_make_matches($state, [[$ch, $tg]], $round);
    if ($round === $cur && isset($state['session']) && (int)($state['session']['round'] ?? 0) === $cur) {
        unset($state['session']['picks'][$ch]);
        unset($state['session']['queue'][$ch]);
    }
    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok([
        'message' => '已指定对阵（' . te_round_label($round) . '）：' . te_member_name($state, $ch) . ' vs '
            . te_member_name($state, $tg) . ($round > $cur ? ' —— 这一场现在就能打（两边在「我的对战」上报比分即可）' : ''),
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 选手：challenge（提交/改选挑战意向；补选阶段先到先得） ---------- */
if ($action === 'challenge' && $method === 'POST') {
    $uid = need_login();
    $slug = req_slug($body);
    $state = team_open($slug);          // 先按服务器时间推进窗口状态
    if ($state === null) err('尚未建立阵营战');
    if (te_is_finished($state)) err('赛事已结束，无法再发起单挑');

    $cur = te_current_round($state);
    if ($cur <= 1) err('首轮对阵由系统自动生成，无需发起单挑');
    $priv = te_privileged($state);
    if ($priv === null) err('当前双方人数相等，本轮不产生单挑权；请联系主办方改用「本轮自动配对」');

    $sess = team_session($state);
    if ($sess === null) err('本轮匹配尚未开启，请刷新页面后重试');
    $phase = (string)$sess['phase'];
    if ($phase === 'done') err('本轮匹配已结束，无法再指定对手');

    $viewerMid = team_mid_by_uid($state, $uid);
    $isAdm = is_admin();

    /* 撤回本轮意向（窗口内可随时改主意） */
    if (!empty($body['withdraw'])) {
        if (!$isAdm && $viewerMid === '') err('你的账号不在本赛事阵营名单中，请联系主办方');
        $who = $isAdm ? clean_str((string)($body['challenger'] ?? $viewerMid), 60) : $viewerMid;
        unset($state['session']['picks'][$who]);
        if (!team_save($slug, $state)) err('保存失败', 500);
        ok(['message' => '已撤回本轮挑战意向', 'state' => team_state_view($state, $slug, $uid)]);
    }

    /* 组装 [挑战者, 目标] */
    $raw = $body['challenges'] ?? null;
    if (!is_array($raw)) {
        if (!empty($body['target'])) $raw = [['challenger' => ($body['challenger'] ?? ''), 'target' => $body['target']]];
        else $raw = [];
    }
    $chal = [];
    foreach ($raw as $one) {
        if (!is_array($one)) $one = ['target' => $one];
        $ch = clean_str((string)($one['challenger'] ?? ''), 60);
        $tg = clean_str((string)($one['target'] ?? ''), 60);
        if ($ch === '') $ch = $viewerMid;          // 默认以自己为挑战者
        if ($tg === '') continue;
        $chal[] = [$ch, $tg];
    }
    if (!$chal) err('请指定对手');
    if (!$isAdm) {
        if ($viewerMid === '') err('你的账号不在本赛事阵营名单中，请联系主办方');
        foreach ($chal as $one) {
            if ($one[0] !== $viewerMid) err('只能以自己的名义发起单挑');
        }
    }

    $bad = te_validate_challenges($state, $chal);
    if ($bad !== null) err($bad);

    $taken = team_round_taken($state, $cur);

    /* —— 阶段 1：主匹配窗口 —— 只登记意向，不锁定；同一目标可被多人抢，结算时抽签 */
    if ($phase === 'window') {
        $names = [];
        foreach ($chal as $one) {
            $ch = $one[0]; $tg = $one[1];
            if (isset($taken[$ch])) err('「' . te_member_name($state, $ch) . '」本轮已有对局');
            if (isset($taken[$tg])) err('「' . te_member_name($state, $tg) . '」本轮已被指定或已有对局');
            $state['session']['picks'][$ch] = $tg;   // 覆盖式写入：窗口内允许改选
            $names[] = te_member_name($state, $ch) . ' → ' . te_member_name($state, $tg);
        }
        if (!team_save($slug, $state)) err('保存失败', 500);
        $leftMin = (int)ceil(max(0, (int)$state['session']['deadline'] - time()) / 60);
        ok([
            'message' => '挑战意向已登记（窗口内可随时改选／撤回）：' . implode('；', $names)
                . '。主匹配还剩约 ' . $leftMin . ' 分钟，若该对手被多人指定将随机抽签',
            'state'   => team_state_view($state, $slug, $uid),
        ]);
    }

    /* —— 阶段 3：补选 —— 先到先得，选中即锁定成场 */
    $queue = (array)($state['session']['queue'] ?? []);
    $pairs = [];
    foreach ($chal as $one) {
        $ch = $one[0]; $tg = $one[1];
        if (!$isAdm && !isset($queue[$ch])) {
            err('「' . te_member_name($state, $ch) . '」本轮不需要补选（已有对局或不在补选队列）');
        }
        if (isset($taken[$ch])) err('「' . te_member_name($state, $ch) . '」本轮已有对局');
        if (isset($taken[$tg])) err('「' . te_member_name($state, $tg) . '」刚被其他选手抢先指定，请换一个对手');
        foreach ($pairs as $p) {
            if ($p[0] === $ch) err('同一选手本轮只能指定一次');
            if ($p[1] === $tg) err('本轮不可多人挑选同一名对手');
        }
        $taken[$ch] = true;
        $taken[$tg] = true;
        $pairs[] = [$ch, $tg];
        unset($state['session']['queue'][$ch]);
    }
    te_make_matches($state, $pairs, $cur);
    if (!count((array)($state['session']['queue'] ?? []))) {
        $state['session']['phase'] = 'done';
        $state['session']['deadline'] = 0;
        $state['session']['closedAt'] = date('Y-m-d H:i:s');
    }
    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);

    $names = [];
    foreach ($pairs as $p) $names[] = te_member_name($state, $p[0]) . ' vs ' . te_member_name($state, $p[1]);
    ok([
        'message' => '补选成功（先到先得）：' . implode('；', $names),
        'state'   => team_state_view($state, $slug, $uid),
    ]);
}

/* ---------- 选手：report（上报比分） ---------- */
if ($action === 'report' && $method === 'POST') {
    $uid = need_login();
    $slug = req_slug($body);
    $state = team_load($slug);
    if ($state === null) err('尚未建立阵营战');

    $mid = team_mid_by_uid($state, $uid);
    if ($mid === '') err('你的账号不在本赛事阵营名单中，请联系主办方');

    $id = (int)($body['match_id'] ?? 0);
    $idx = -1;
    foreach ($state['matches'] as $i => $x) { if ((int)$x['id'] === $id) { $idx = $i; break; } }
    if ($idx < 0) err('场次不存在');
    $x = $state['matches'][$idx];
    if ($x['a'] !== $mid && $x['b'] !== $mid) err('你不是本场选手');
    if ($x['status'] === 'confirmed') err('本场已结束，不能重复上报');

    $ft = (int)ceil(((int)($state['bestOf'] ?? 3)) / 2);
    $wins = (int)($body['wins'] ?? -1);
    $opp  = (int)($body['opp'] ?? -1);
    if ($wins < 0 || $opp < 0 || $wins === $opp || max($wins, $opp) !== $ft) {
        err('BO' . (int)$state['bestOf'] . ' 需一方先到 ' . $ft . ' 胜，且不能为平局');
    }
    $slot = ($x['a'] === $mid) ? 'a' : 'b';
    $note = clean_str($body['note'] ?? '', 200);
    $state['matches'][$idx]['reports'][$slot] = [
        'uid' => $uid, 'wins' => $wins, 'opp' => $opp, 'note' => $note, 'time' => date('Y-m-d H:i:s'),
    ];

    /* —— 仅胜者上报（赛事设置 reportMode=winner）：提交即生效，负者直接淘汰，无需对手确认 —— */
    if (team_report_mode($slug) === 'winner') {
        $wA = ($slot === 'a') ? $wins : $opp;              // 换算成 A/B 视角的比分
        $wB = ($slot === 'a') ? $opp : $wins;
        // 谁报谁赢；若上报自己告负（认负），则判对手晋级
        $winnerMid = ($wins > $opp) ? $mid : (($slot === 'a') ? $x['b'] : $x['a']);
        $state['matches'][$idx]['reports'] = ['a' => null, 'b' => null];
        te_apply_winner($state, $id, $winnerMid, $wA, $wB, 'winner');
        if (!team_save($slug, $state)) err('保存失败', 500);
        ok([
            'message'  => '已上报并生效（本赛事为「仅胜者上报」）：'
                          . te_member_name($state, $winnerMid) . ' 获胜晋级，负方已被淘汰',
            'disputed' => false,
            'state'    => team_state_view($state, $slug, $uid),
        ]);
    }

    // 双方都上报 → 比对；一致则确认（负者淘汰），不一致标记争议
    $ra = $state['matches'][$idx]['reports']['a'];
    $rb = $state['matches'][$idx]['reports']['b'];
    $msg = '已上报，等待对手确认';
    $disputed = false;
    if ($ra && $rb) {
        if ((int)$ra['wins'] === (int)$rb['opp'] && (int)$ra['opp'] === (int)$rb['wins']) {
            $winsA = (int)$ra['wins'];
            $winsB = (int)$ra['opp'];
            $winner = ($winsA > $winsB) ? $x['a'] : $x['b'];
            $state['matches'][$idx]['scoreA'] = $winsA;
            $state['matches'][$idx]['scoreB'] = $winsB;
            $state['matches'][$idx]['reports'] = ['a' => null, 'b' => null];
            te_apply_winner($state, $id, $winner, $winsA, $winsB, 'both');
            $msg = '双方上报一致，成绩已确认：' . te_member_name($state, $winner) . ' 获胜晋级';
        } else {
            $state['matches'][$idx]['status'] = 'disputed';
            $disputed = true;
            $msg = '双方上报不一致，已标记为争议，请等待主办方仲裁';
        }
    }
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok(['message' => $msg, 'disputed' => $disputed, 'state' => team_state_view($state, $slug, $uid)]);
}

/* ---------- 主办方：set_result（直接判定） ---------- */
if ($action === 'set_result' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_load($slug);
    if ($state === null) err('尚未建立阵营战');

    $id = (int)($body['match_id'] ?? 0);
    $x = te_find_match($state, $id);
    if ($x === null) err('场次不存在');

    $w = (string)($body['winner'] ?? '');
    $winner = '';
    if ($w === 'a' || $w === 'b') $winner = $x[$w];
    else {
        foreach (['a', 'b'] as $k) { if ($x[$k] === $w) $winner = $w; }
    }
    // 也允许传 mid
    if ($winner === '') { if ($w === $x['a'] || $w === $x['b']) $winner = $w; }
    if ($winner === '') err('请指定胜者（winner = a / b 或成员 mid）');

    $ft = (int)ceil(((int)($state['bestOf'] ?? 3)) / 2);
    $sa = array_key_exists('scoreA', $body) ? (int)$body['scoreA'] : ($winner === $x['a'] ? $ft : 0);
    $sb = array_key_exists('scoreB', $body) ? (int)$body['scoreB'] : ($winner === $x['b'] ? $ft : 0);

    /* 已结束的场次也允许再来一次 —— 即「改判」：覆盖原比分、把原胜者改判为淘汰 */
    $before = (string)($x['status'] ?? '');
    $oldWin = $x['winner'];
    $rejudge = ($before === 'confirmed' && $oldWin !== null && (string)$oldWin !== (string)$winner);

    $idx = -1;
    foreach ($state['matches'] as $i => $y) { if ((int)$y['id'] === $id) { $idx = $i; break; } }
    if ($idx >= 0) $state['matches'][$idx]['reports'] = ['a' => null, 'b' => null];   // 清掉双方旧上报

    te_apply_winner($state, $id, $winner, $sa, $sb, 'admin');
    team_rebuild_eliminated($state);       // 改判后重算淘汰表，清掉旧负者残留
    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);
    $loser = ($x['a'] === $winner) ? $x['b'] : $x['a'];
    ok([
        'message' => ($rejudge ? '已改判：' : '已判定：') . te_member_name($state, $winner) . ' 获胜（'
            . te_member_name($state, $loser) . ' 淘汰）'
            . ($rejudge ? '。原胜者「' . te_member_name($state, (string)$oldWin) . '」已恢复为在场，请核对后续轮次对阵' : ''),
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 主办方：reopen（撤销某场成绩，回到「待开赛」） ---------- */
if ($action === 'reopen' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_load($slug);
    if ($state === null) err('尚未建立阵营战');

    $id = (int)($body['match_id'] ?? 0);
    $idx = -1;
    foreach ($state['matches'] as $i => $x) { if ((int)$x['id'] === $id) { $idx = $i; break; } }
    if ($idx < 0) err('场次不存在');
    $x = $state['matches'][$idx];
    if ($x['status'] === 'pending' && $x['winner'] === null && !$x['reports']['a'] && !$x['reports']['b']) {
        err('本场还没有任何成绩 / 上报，无需撤销');
    }
    $loserName = ($x['winner'] !== null) ? te_member_name($state, (string)$x['winner'] === $x['a'] ? $x['b'] : $x['a']) : '';

    $state['matches'][$idx]['status']  = 'pending';
    $state['matches'][$idx]['winner']  = null;
    $state['matches'][$idx]['scoreA']  = null;
    $state['matches'][$idx]['scoreB']  = null;
    $state['matches'][$idx]['decided'] = '';
    $state['matches'][$idx]['reports'] = ['a' => null, 'b' => null];
    $state['matches'][$idx]['note']    = '主办方撤销成绩，回到待开赛';
    team_rebuild_eliminated($state);
    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok([
        'message' => '已撤销 M' . $id . ' 的成绩，本场回到「待开赛」（双方可重新上报）'
            . ($loserName ? '，' . $loserName . ' 已恢复为在场' : '')
            . '。注意：若原胜者已经打过后续轮次，后续场次不会自动重排，请自行核对。',
        'state'   => team_state_view($state, $slug, logged_uid()),
    ]);
}

/* ---------- 主办方：remove_match（删除误操作的场次） ---------- */
if ($action === 'remove_match' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_load($slug);
    if ($state === null) err('尚未建立阵营战');
    $id = (int)($body['match_id'] ?? 0);
    $found = false;
    $kept = [];
    foreach ($state['matches'] as $x) {
        if ((int)$x['id'] === $id) { $found = true; continue; }
        $kept[] = $x;
    }
    if (!$found) err('场次不存在');
    $state['matches'] = $kept;
    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok(['message' => '已撤销这一场（两人本轮变成轮空，不淘汰、不算输；已打完的场次不受影响）',
        'state' => team_state_view($state, $slug, logged_uid())]);
}

/* ---------- 主办方：round_clear（撤销某一轮「还没开打」的场次，人退回出战名单） ----------
 * 场景：用出战名单生成的对阵排错了（人选不对 / 想重排），需要整轮撤回重来。
 *   · 只删未开打的场次；已打完（confirmed）的原样保留，不受影响
 *   · 被撤销的选手自动退回出战名单 —— 撤销后这一轮就空了，名单重新指向这一轮，
 *     改完人选点「按名单生成」即可重排（不用再一个个重新报名）
 */
if ($action === 'round_clear' && $method === 'POST') {
    need_admin();
    $slug  = req_slug($body);
    $state = team_open($slug);
    if ($state === null) err('尚未建立阵营战');

    $round = (int)($body['round'] ?? 0);
    if ($round <= 0) $round = te_lineup_round($state);
    if (!te_round_exists($state, $round)) err('第 ' . $round . ' 轮还没有对阵');

    $kept = [];
    $back = [];
    $removedN = 0;
    foreach ($state['matches'] as $x) {
        if ((int)$x['round'] !== $round || ($x['status'] ?? '') === 'confirmed') { $kept[] = $x; continue; }
        $removedN++;
        foreach ([$x['a'], $x['b']] as $mid) {
            if (!te_is_alive($state, $mid)) continue;        // 期间已被淘汰的人不退回名单
            $back[(string)$mid] = true;
        }
    }
    if ($removedN === 0) err('第 ' . $round . ' 轮的场次都已经打完了，没法撤销（要改结果请用「改判」）');

    $state['matches'] = $kept;

    $uid  = (int)logged_uid();
    $now  = date('Y-m-d H:i:s');
    $have = [];
    foreach (['A', 'B'] as $k) {
        if (!isset($state['lineup'][$k]) || !is_array($state['lineup'][$k])) $state['lineup'][$k] = [];
        foreach ($state['lineup'][$k] as $one) {
            $have[is_array($one) ? (string)($one['mid'] ?? '') : (string)$one] = true;
        }
    }
    $addedN = 0;
    foreach (array_keys($back) as $mid) {
        $side = te_side_of($state, $mid);
        if ($side === '' || isset($have[$mid])) continue;
        $state['lineup'][$side][] = ['mid' => $mid, 'by' => $uid, 'at' => $now];
        $state['lineup']['log'][] = ['mid' => $mid, 'name' => te_member_name($state, $mid), 'side' => $side,
            'act' => 'add', 'by' => $uid, 'byName' => team_name_by_uid($uid), 'at' => $now];
        $addedN++;
    }
    if (count($state['lineup']['log']) > 120) $state['lineup']['log'] = array_slice($state['lineup']['log'], -120);

    te_recompute($state);
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok([
        'message' => '已撤销「' . te_round_label($round) . '」还没开打的 ' . $removedN . ' 场'
            . ($addedN > 0 ? '，' . $addedN . ' 人已退回出战名单 —— 改完人选点「按名单生成」即可重排' : '')
            . '（已打完的场次不受影响）',
        'state'   => team_state_view($state, $slug, $uid),
    ]);
}

/* ---------- 主办方：advance（截止结算 / 手动结束） ---------- */
if ($action === 'advance' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    $state = team_load($slug);
    if ($state === null) err('尚未建立阵营战');

    $mode = clean_str($body['mode'] ?? 'settle', 20);
    if ($mode === 'settle') {          // 到截止日直接结算（结束赛事）
        $state['finished'] = true;
        $state['status'] = 'finished';
        $aliveA = te_side_alive_count($state, 'A');
        $aliveB = te_side_alive_count($state, 'B');
        $ws = te_winner_side($state);                 // 一方全员出局 → 直接判该方胜
        if ($ws === null && $aliveA !== $aliveB) {    // 双方都还有人 → 按剩余人数判读
            $ws = ($aliveA > $aliveB) ? 'A' : 'B';
        }
        $state['settleWinner'] = $ws;                 // 供展示（双方人数相同则为 null = 平）
        $tally = '（结算时剩余：' . te_side_name($state, 'A') . ' ' . $aliveA . ' 人 · '
               . te_side_name($state, 'B') . ' ' . $aliveB . ' 人）';
        $msg = $ws
            ? '比赛已结算：' . te_side_name($state, $ws) . ' 阵营获胜 ' . $tally
            : '比赛已结算：双方剩余人数相同，判为平局 ' . $tally;
        team_mark_event_finished($slug);              // 同步把赛事标记为「已结束」
    } else {
        te_recompute($state);
        $msg = '已重新统计：' . te_side_name($state, 'A') . ' 剩 ' . te_side_alive_count($state, 'A')
             . ' 人 · ' . te_side_name($state, 'B') . ' 剩 ' . te_side_alive_count($state, 'B') . ' 人';
    }
    if (!team_save($slug, $state)) err('保存失败', 500);
    ok(['message' => $msg, 'state' => team_state_view($state, $slug, logged_uid())]);
}

/* ---------- 主办方：reset ---------- */
if ($action === 'reset' && $method === 'POST') {
    need_admin();
    $slug = req_slug($body);
    if (!slug_ok($slug)) err('赛事标识无效');
    $f = team_file($slug);
    if (is_file($f) && !@unlink($f)) err('删除失败，请检查目录写权限', 500);
    ok(['message' => '阵营战数据已清空']);
}

err('未知 action：' . $action, 404);
