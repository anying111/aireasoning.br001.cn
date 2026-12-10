<?php
/**
 * 长歌杯赛事系统 —— 后端 API
 *
 * 功能（与本站 vote.php / admin.php 同一套部署模式：宝塔 + PHP + data/ 下 JSON 存储）：
 *   - 选手自助注册账号 / 登录 / 退出
 *   - 报名参赛（必填战网 ID，注册账号名与战网 ID 允许不一致）
 *   - 报名审核（主办方后台通过 / 驳回；可设为自动通过）
 *   - 按已报名选手自动生成"单败淘汰"对阵，逐轮生成（BO3 默认，轮空自动晋级）
 *   - 每场比赛由双方选手分别上报比分（+ 备注，无需上传截图）
 *       双方数据一致 → 成绩自动通过，胜者晋级；
 *       数据不一致 / 异常 → 标记为"争议"，等待主办方仲裁
 *   - 主办方仲裁：人工判定 / 打回重传 / 标记异议；报名、对阵、成绩全流程管理
 *
 * 多赛事平台：账号库全局，每场比赛一个独立数据包。
 *   - data/users.json            账号库（站点级，所有比赛共用）
 *   - data/events.json           赛事注册表（每场比赛的 slug / 名称 / 顺序）
 *   - data/events/{slug}/event.json       该场赛事信息与配置
 *   - data/events/{slug}/players.json     该场报名名单
 *   - data/events/{slug}/matches.json     该场对阵与战绩
 *   - data/events/{slug}/uploads/         该场战绩截图
 *   - data/admin.key                    主办方管理密码（与投票后台共用）
 *
 * 接口一览（详见下方分发逻辑）：
 *   公开：   GET  state | POST register / login / logout
 *   选手：   POST apply / report / withdraw / match_ban | GET media / my_regs（我的报名列表）
 *   主办方： POST login(admin) | GET admin_state | POST event_save / admin_player_decide /
 *           bracket_gen / judge / next_round / admin_ban_reset / rematch / reopen / stage_set / reset_event | GET export
 *
 * 赛制配置（event.json）：
 *   - bestOf:     默认单场赛制 BO（1/3/5/7）
 *   - bestOfs:    分轮 BO 数组（第 1 轮起），如 [3,3,5] = 第 1、2 轮 BO3、第 3 轮起 BO5；空 = 全程 bestOf
 *   - deckRule:   卡组模式 free 常规 / conquest 征服 / kof KOF
 *   - deckCount:  每方自备职业数（用于赛制说明）
 *   - banEnabled: 职业 Ban（每场双方各禁对方 1 职业，双方提交后互相公开；ban 用炉石 11 职业索引 1-11）
 */
/* 登录保持 30 天：
   PHP 默认 session 24 分钟就会被回收，微信里表现为「关掉就要重新登录」。
   这里把赛事系统的 session 放到独立目录并延长到 30 天，同时 cookie 也保持 30 天。 */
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
if (!function_exists('mb_strtolower')) {
    function mb_strtolower($s) { return strtolower((string)$s); }
}
/* mb_strpos 只用于「是否包含子串」的判断，字节级 strpos 与字符级结果一致（UTF-8 前缀安全） */
if (!function_exists('mb_strpos')) {
    function mb_strpos($h, $n, $offset = 0) { return strpos((string)$h, (string)$n, (int)$offset); }
}

$rootDir = __DIR__ . '/../data';
$eventsDir = $rootDir . '/events';            // 每场比赛一个独立目录 data/events/{slug}/
$regFile   = $rootDir . '/events.json';       // 赛事注册表（站点级：记录每场比赛的 slug / 名称 / 创建顺序）
$usersFile = $rootDir . '/users.json';        // 账号库（站点级：所有比赛共用一套账号）
$keyFile     = $rootDir . '/admin.key';
$sponsorsFile = $rootDir . '/sponsors.json';   // 站点级收款人（可被多场比赛共用）
$sponsorQrDir = $rootDir . '/sponsor_qr';      // 收款二维码图片
$ppDir        = $rootDir . '/profile_photos';   // 个人中心「选手资料」全局照片（站点级，全赛事共用）
$keepFile    = $rootDir . '/keep.json';        // 长期登录令牌（30 天免登录，独立于 PHP session）
$clanFile    = $rootDir . '/clan.json';        // 站点级「同战队规避」配置（战队名清单，抽签时避免同战队内战）
$teamsFile   = $rootDir . '/teams.json';        // 站点级「战队展示」登记（战队名 + 成员账号 + 一句话宣言）
$auditFile   = $rootDir . '/audit.json';       // 管理操作日志（重置密码等，站点级）
$feedbackFile = $rootDir . '/feedback.json';   // 站点级「网站建议」墙（大家提建议，主办方回复 / 采纳 / 感谢）

/* 长期登录（30 天）：用自有 token cookie 兜底，不依赖 PHP session 是否被服务器回收 */
const KEEP_COOKIE = 'hs_keep';
const KEEP_DAYS   = 30;

/** keep.json 的「加锁 → 读 → 改 → 写」原子更新。
 *  旧实现是先无锁读、再单独加锁整体覆盖写：多人同时登录时，后一个请求会用自己
 *  读到的旧内容覆盖整个文件，把前一个请求刚签发的令牌抹掉 —— 这正是「勾了记住
 *  登录、下次却仍要重登」的原因之一。这里把读改写放进同一把锁里解决。 */
function keep_file_update($fn) {
    global $keepFile;
    $fp = @fopen($keepFile, 'c+');
    if (!$fp) return false;
    $ok = false;
    if (flock($fp, LOCK_EX)) {
        rewind($fp);
        $raw = stream_get_contents($fp);
        $d = json_decode((string)$raw, true);
        if (!is_array($d) || !isset($d['list']) || !is_array($d['list'])) $d = ['list' => []];
        foreach ($d['list'] as $k => $v) {                       // 顺手清理过期令牌
            if (empty($v['exp']) || (int)$v['exp'] < time()) unset($d['list'][$k]);
        }
        $d = call_user_func($fn, $d);
        if (is_array($d)) {
            ftruncate($fp, 0);
            rewind($fp);
            fwrite($fp, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
            fflush($fp);
            $ok = true;
        }
        flock($fp, LOCK_UN);
    }
    fclose($fp);
    return $ok;
}

/** 统一写令牌 cookie：HTTPS 时自动加 Secure，并显式声明 SameSite=Lax */
function keep_cookie_send($tok, $exp) {
    $secure = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (isset($_SERVER['SERVER_PORT']) && (int)$_SERVER['SERVER_PORT'] === 443);
    if (PHP_VERSION_ID >= 70300) {
        setcookie(KEEP_COOKIE, $tok, [
            'expires'  => $exp,
            'path'     => '/',
            'domain'   => '',
            'secure'   => $secure,
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    } else {
        setcookie(KEEP_COOKIE, $tok, $exp, '/; SameSite=Lax', '', $secure, true);
    }
    if ($tok === '' || $exp < time()) unset($_COOKIE[KEEP_COOKIE]);
    else $_COOKIE[KEEP_COOKIE] = $tok;
}

/** 签发 30 天令牌；成功返回令牌字符串，写入失败返回空串 */
function keep_login_issue($uid, $isAdmin) {
    $tok = function_exists('random_bytes')
        ? bin2hex(random_bytes(16))
        : md5(uniqid('', true) . microtime(true) . mt_rand());
    $ok = keep_file_update(function ($d) use ($tok, $uid, $isAdmin) {
        $d['list'][$tok] = [
            'uid' => (int)$uid, 'admin' => !empty($isAdmin) ? 1 : 0,
            'exp' => time() + KEEP_DAYS * 86400,
        ];
        return $d;
    });
    if (!$ok) return '';
    keep_cookie_send($tok, time() + KEEP_DAYS * 86400);
    return $tok;
}

/** 读取长期令牌 → ['uid'=>x,'admin'=>bool]，无效返回 null */
function keep_login_get() {
    if (empty($_COOKIE[KEEP_COOKIE])) return null;
    $tok = (string)$_COOKIE[KEEP_COOKIE];
    if (!preg_match('/^[a-f0-9]{32}$/', $tok)) return null;
    global $keepFile;
    $d = json_read($keepFile, ['list' => []]);
    if (!is_array($d['list']) || !isset($d['list'][$tok])) return null;
    $rec = $d['list'][$tok];
    if (empty($rec['exp']) || (int)$rec['exp'] < time()) return null;
    return ['uid' => (int)$rec['uid'], 'admin' => !empty($rec['admin'])];
}

function keep_login_clear() {
    if (empty($_COOKIE[KEEP_COOKIE])) return;
    $tok = (string)$_COOKIE[KEEP_COOKIE];
    keep_file_update(function ($d) use ($tok) {
        unset($d['list'][$tok]);
        return $d;
    });
    keep_cookie_send('', time() - 3600);
}
/* —— 以下路径为「当前赛事」的运行时值：每场请求经 select_event() 定位到 data/events/{slug}/ —— */
$tDir = $eventsDir;
$eventFile   = '';
$playersFile = '';
$matchesFile = '';
$upDir       = '';
$sponsorFile = '';
$streamsFile = '';

/* 双败淘汰（胜者组/败者组）纯算法库 */
require_once __DIR__ . '/de_engine.php';
/* 分组双败（小组赛 + 决赛日）引擎，format = 'grouped' */
require_once __DIR__ . '/grouped_engine.php';
/* 圆桌赛制（分桌双败 → 出线赛段单败）引擎，format = 'roundtable' */
require_once __DIR__ . '/roundtable_engine.php';
/* 微信网页授权登录（公共函数库） */
require_once __DIR__ . '/wx_lib.php';

/* ================= 基础工具 ================= */

function respond($arr, $code = 200) {
    http_response_code($code);
    // API 响应一律禁用各层缓存（CDN / 反代 / 浏览器），防止赛程、比分等实时数据被缓存成旧值
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');
    header('Expires: 0');
    echo json_encode($arr, JSON_UNESCAPED_UNICODE);
    exit;
}

function err($msg, $code = 400) {
    respond(['ok' => false, 'message' => $msg], $code);
}

function ok($payload = []) {
    respond(array_merge(['ok' => true], $payload));
}

function ensure_dirs() {
    global $eventsDir, $sponsorQrDir, $ppDir;
    if (!is_dir($eventsDir)) @mkdir($eventsDir, 0775, true);
    if (!is_dir($sponsorQrDir)) @mkdir($sponsorQrDir, 0775, true);
    if (!is_dir($ppDir)) @mkdir($ppDir, 0775, true);
}

function ensure_event_dirs($dir) {
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    if (!is_dir($dir . '/uploads')) @mkdir($dir . '/uploads', 0775, true);
}

/* ================= 多赛事注册表 / 当前赛事定位 ================= */

function slug_ok($s) {
    return preg_match('/^[A-Za-z0-9][A-Za-z0-9_\-]{1,39}$/', (string)$s) === 1;
}

function load_reg() {
    global $regFile;
    return json_read($regFile, ['seq' => 0, 'list' => []]);
}

function save_reg($reg) {
    global $regFile;
    return json_write($regFile, $reg);
}

function reg_find($reg, $slug) {
    foreach ($reg['list'] as $r) {
        if (strcasecmp((string)$r['slug'], (string)$slug) === 0) return $r;
    }
    return null;
}

/** 校验并定位到某场比赛：把全局文件路径切到 data/events/{slug}/，返回注册表项 */
function select_event($slug) {
    global $eventsDir;
    $slug = clean_str((string)$slug, 40);
    if ($slug === '' || !slug_ok($slug)) err('缺少有效的赛事标识，请从「赛事中心」选择一场比赛', 400);
    $reg = load_reg();
    $meta = reg_find($reg, $slug);
    if (!$meta) err('找不到该赛事（' . $slug . '），请从「赛事中心」重新进入', 404);
    $dir = $eventsDir . '/' . $slug;
    if (!is_dir($dir)) err('赛事数据目录缺失：' . $slug, 404);
    $GLOBALS['tDir'] = $dir;
    $GLOBALS['eventFile']   = $dir . '/event.json';
    $GLOBALS['playersFile'] = $dir . '/players.json';
    $GLOBALS['matchesFile'] = $dir . '/matches.json';
    $GLOBALS['upDir']       = $dir . '/uploads';
    $GLOBALS['sponsorFile'] = $dir . '/sponsor.json';
    $GLOBALS['streamsFile'] = $dir . '/streams.json';
    $GLOBALS['payoutsFile'] = $dir . '/payouts.json';
    $GLOBALS['lotteryFile'] = $dir . '/lottery.json';
    $GLOBALS['tablesFile']  = $dir . '/tables.json';   // 直播桌登记（P0-3 起写入）
    $GLOBALS['deckFile']    = $dir . '/decklists.json'; // 八强交牌表 + 个人照片（P2 起写入）
    return $meta;
}

/** 从请求中取赛事标识：统一约定各接口通过 URL 参数 e=slug 传入（GET 与 POST 均支持） */
function req_event_slug() {
    $e = isset($_REQUEST['e']) ? trim((string)$_REQUEST['e']) : '';
    return clean_str($e, 40);
}

/**
 * 读取 JSON 请求体（后台提交大图片时用）。
 * 若 POST 内容超过 post_max_size，PHP 会先把请求体丢掉（同时 $_POST 为空），
 * 此时业务逻辑会拿到空数组 → 看起来"保存成功但其实什么都没存"。
 * 这里遇到这种情况直接报错说明原因，避免把「上传失败」变成静默失败。
 */
function req_json_body($what = '提交内容') {
    $raw  = (string)file_get_contents('php://input');
    $body = json_decode($raw, true);
    if (is_array($body)) return $body;
    $len = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($len > 0 && trim($raw) === '') {
        err($what . '过大（约 ' . round($len / 1048576, 1) . 'MB），已被服务器丢弃：当前 post_max_size = '
            . ini_get('post_max_size') . '。请把图片压小后重试，或让主机把 post_max_size / upload_max_filesize 调到 8M 以上', 413);
    }
    return [];
}

function json_read($file, $default = null) {
    if (!is_file($file)) return $default;
    $d = json_decode((string)file_get_contents($file), true);
    return is_array($d) ? $d : $default;
}

function json_write($file, $arr) {
    $fp = @fopen($file, 'c+');
    if (!$fp) return false;
    $ok = false;
    if (flock($fp, LOCK_EX)) {
        ftruncate($fp, 0);
        rewind($fp);
        fwrite($fp, json_encode($arr, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
        fflush($fp);
        flock($fp, LOCK_UN);
        $ok = true;
    }
    fclose($fp);
    return $ok;
}

function now_str() { return date('Y-m-d H:i:s'); }

function clean_str($s, $max = 500) {
    $s = is_string($s) ? trim($s) : '';
    $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/u', '', $s);
    return mb_substr($s, 0, $max);
}

/* ================= 用户 / 报名 ================= */

function load_users() {
    global $usersFile;
    return json_read($usersFile, ['seq' => 0, 'users' => []]);
}

function load_players() {
    global $playersFile;
    return json_read($playersFile, ['list' => []]);
}

function load_matches() {
    global $matchesFile;
    return json_read($matchesFile, ['meta' => ['size' => 0, 'rounds' => 0], 'list' => []]);
}

/* ================= 直播 / 转播位（赛事级，主办方审核后展示） ================= */

function load_streams() {
    global $streamsFile;
    $d = json_read($streamsFile, null);
    if (!is_array($d) || !isset($d['list']) || !is_array($d['list'])) return ['seq' => 0, 'list' => []];
    $d['seq'] = (int)($d['seq'] ?? 0);
    return $d;
}

function save_streams($d) {
    global $streamsFile;
    return json_write($streamsFile, $d);
}

/** 直播平台：key => 显示名 */
function stream_platforms() {
    return ['bilibili' => 'B站直播', 'douyin' => '抖音直播', 'huya' => '虎牙直播', 'douyu' => '斗鱼直播', 'other' => '其他平台'];
}

/** 对外展示：仅已审核通过的直播间 */
function streams_public_view() {
    $pl = stream_platforms();
    $out = [];
    foreach (load_streams()['list'] as $s) {
        if (($s['status'] ?? '') !== 'approved') continue;
        $out[] = [
            'id' => (int)$s['id'],
            'name' => (string)$s['name'],
            'desc' => (string)($s['desc'] ?? ''),
            'url' => (string)$s['url'],
            'platform' => (string)$s['platform'],
            'platformName' => $pl[$s['platform']] ?? '其他平台',
            'time' => (string)($s['time'] ?? ''),
        ];
    }
    return $out;
}

/** 宣传 / 报道平台：key => 显示名 */
function promo_platforms() {
    return ['bilibili' => 'B站', 'netease' => '网易大神', 'wechat' => '微信公众号',
            'douyin' => '抖音', 'weibo' => '微博', 'other' => '其他'];
}

/**
 * 对外展示：赛事宣传 / 报道位
 * 配置在 data/events/{slug}/event.json 的 promos 数组：
 *   "promos": [{"name":"B站宣传视频","desc":"...","url":"https://...","platform":"bilibili"}]
 */
function promos_view($ev) {
    $pl = promo_platforms();
    $out = [];
    $list = (isset($ev['promos']) && is_array($ev['promos'])) ? $ev['promos'] : [];
    foreach ($list as $p) {
        $name = trim((string)($p['name'] ?? ''));
        $url  = trim((string)($p['url'] ?? ''));
        if ($name === '' || $url === '') continue;
        if (!preg_match('#^https?://[^\s]+$#i', $url)) continue;
        $key = (string)($p['platform'] ?? 'other');
        if (!isset($pl[$key])) $key = 'other';
        $out[] = [
            'name'         => $name,
            'desc'         => (string)($p['desc'] ?? ''),
            'url'          => $url,
            'platform'     => $key,
            'platformName' => $pl[$key],
        ];
    }
    return $out;
}

/**
 * 对外展示：赛事解说战网 ID
 * 配置在 data/events/{slug}/event.json 的 casters 数组：
 *   "casters": ["小虎牙#51888", "雪糕#5956"]
 * 选手需在比赛开始前把这些解说加为战网好友，页面上一键复制
 */
function casters_view($ev) {
    $out = [];
    $list = (isset($ev['casters']) && is_array($ev['casters'])) ? $ev['casters'] : [];
    foreach ($list as $c) {
        if (is_array($c)) $c = (string)($c['tag'] ?? $c['name'] ?? '');
        $c = trim((string)$c);
        if ($c === '') continue;
        $out[] = mb_substr($c, 0, 40);
        if (count($out) >= 30) break;
    }
    return $out;
}

/**
 * 双战队阵营战配置：event.json 的 vsTeams 数组（最多 2 队）
 *   "vsTeams": [
 *     {"key":"A","name":"雾都","logo":"img/wudu-logo.jpg","slogan":"WUDU GAMING"},
 *     {"key":"B","name":"啤酒屋","logo":"img/beer-logo.png","slogan":"啤酒屋"}
 *   ]
 * 配置后：报名时须选择所属战队；赛事页显示双方队标；开赛按所选战队编入阵营。
 * 返回 [{key,name,logo,slogan}]（未配置返回 []）
 */
function vs_teams_view($ev) {
    $out = [];
    $list = (isset($ev['vsTeams']) && is_array($ev['vsTeams'])) ? $ev['vsTeams'] : [];
    foreach ($list as $i => $t) {
        if (!is_array($t)) continue;
        $name = trim((string)($t['name'] ?? ''));
        if ($name === '') continue;
        $key = strtoupper(trim((string)($t['key'] ?? '')));
        if ($key !== 'A' && $key !== 'B') $key = ($i === 0) ? 'A' : 'B';
        $logo = trim((string)($t['logo'] ?? ''));
        if ($logo !== '' && !preg_match('#^(https?://|/|img/|images/)#i', $logo)) $logo = '';
        $out[] = [
            'key'    => $key,
            'name'   => mb_substr($name, 0, 20),
            'logo'   => $logo,
            'slogan' => mb_substr(trim((string)($t['slogan'] ?? '')), 0, 40),
        ];
        if (count($out) >= 2) break;
    }
    return $out;
}

/**
 * 校验报名所选战队：赛事未配置阵营战 → 返回 ''；已配置但选项非法 → 返回 null。
 */
function vs_team_key($ev, $key) {
    $teams = vs_teams_view($ev);
    if (!$teams) return '';
    $key = strtoupper(trim((string)$key));
    foreach ($teams as $t) { if ($t['key'] === $key) return $key; }
    return null;
}

/**
 * 是否为「双战队阵营战」（event.json 里配了 vsTeams 两队 + teamMode）。
 *
 * 它和 format=vsroll 的「战队全交叉净胜赛」是两种不同的东西：阵营战有自己的一套引擎与数据文件
 * （api/team.php → data/events/{slug}/team.json，页面 team.html），对阵只能由那边生成；
 * 这里返回 true 时，禁止再走 bracket_gen 用普通赛制抽签布阵（否则会出现 matches.json 与 team.json 两套数据打架）。
 */
function is_team_battle($ev) {
    if (($ev['format'] ?? 'single') === 'vsroll') return false;   // 全交叉净胜赛：仍走 bracket_gen
    if (!empty($ev['teamMode'])) return true;
    return count(vs_teams_view($ev)) >= 2;
}

/** 阵营战开赛页地址（供报错文案 / 后台跳转使用） */
function team_battle_url($slug) {
    return 'team.html' . ($slug !== '' ? ('?e=' . rawurlencode($slug)) : '');
}

/* ============ 战队全交叉净胜赛（format=vsroll）============
 * 赛制：两队各 N 人（默认 8），每人与对方战队全员各打一场 BO5 标准征服，
 *       共 N×N 场；按「小局净胜」计分（3-0 记 +3、0-3 记 −3、3-1 记 +2、3-2 记 +1、
 *       2-3 记 −1），两队全员净胜之和较高的一方胜出。
 * 数据：event.json 的 vsRoll（每队人数）+ payout（奖金结算参数）；
 *       对阵仍存在 matches.json，两队名单在对阵生成时快照进 meta.roster。
 */

/** 每队人数配置（默认 8） */
function vsroll_cfg($ev) {
    $c = (isset($ev['vsRoll']) && is_array($ev['vsRoll'])) ? $ev['vsRoll'] : [];
    return ['teamSize' => max(2, min(16, (int)($c['teamSize'] ?? 8)))];
}

/** 奖金结算默认参数 */
function payout_default() {
    return [
        'enabled'    => false,
        'total'      => 800,   // 总奖金
        'winnerPct'  => 70,    // 胜组占比 %（800×70% = 560，其余 30% = 240 归败组）
        'mvpPct'     => 20,    // 每组奖金中划给该组 MVP 的占比 %
        'fine'       => 8,     // 单次惩罚扣款金额（扣款全部进入公共奖池）
        'fineSwept'  => true,  // 惩罚「被零封」：一场 BO5 一小局未胜（如 0-3）
        'fineStreak' => true,  // 惩罚「两连败」：连续输掉两场
        'mvpA'       => 0,     // A 队 MVP（uid，0 = 未指定）
        'mvpB'       => 0,     // B 队 MVP（uid，0 = 未指定）
        'memo'       => '',    // 结算备注（如公共奖池用途）
    ];
}

/** 归一奖金结算参数 */
function payout_norm($d) {
    $def = payout_default();
    if (!is_array($d)) $d = [];
    foreach ($def as $k => $v) { if (!array_key_exists($k, $d)) $d[$k] = $v; }
    $d['enabled']    = !empty($d['enabled']);
    $d['total']      = max(0, (float)$d['total']);
    $d['winnerPct']  = max(0, min(100, (int)$d['winnerPct']));
    $d['mvpPct']     = max(0, min(100, (int)$d['mvpPct']));
    $d['fine']       = max(0, (float)$d['fine']);
    $d['fineSwept']  = !empty($d['fineSwept']);
    $d['fineStreak'] = !empty($d['fineStreak']);
    $d['mvpA']       = max(0, (int)$d['mvpA']);
    $d['mvpB']       = max(0, (int)$d['mvpB']);
    $d['memo']       = mb_substr((string)$d['memo'], 0, 300);
    return $d;
}

/** 是否战队全交叉净胜赛 */
function vsroll_is($ev) { return (($ev['format'] ?? 'single') === 'vsroll'); }

/**
 * 惩罚扣款判定（战队赛「被零封 / 两连败」条款）。
 * $order 为该选手已确认场次，按成绩确认时间升序；返回明细 [{type,label,matchId,at,amount}]。
 *   · swept  被零封：一场里一小局都没赢（0-x）
 *   · streak 两连败：连败场次每累计 2 场计一次（连败 4 场 = 扣 2 次），中间胜一场即清零
 */
function vsroll_fines($order, $cfg) {
    $out = [];
    if (empty($cfg['fineSwept']) && empty($cfg['fineStreak'])) return $out;
    usort($order, function ($p, $q) {
        if ($p['t'] !== $q['t']) return strcmp((string)$p['t'], (string)$q['t']);
        return (int)$p['mid'] - (int)$q['mid'];
    });
    $streak = 0;
    foreach ($order as $o) {
        if (!empty($cfg['fineSwept']) && !$o['win'] && (int)$o['self'] === 0) {
            $out[] = ['type' => 'swept', 'label' => '被零封（0-' . (int)$o['oppScore'] . '）',
                      'matchId' => (int)$o['mid'], 'at' => (string)$o['t'], 'amount' => (float)$cfg['fine']];
        }
        if (!empty($cfg['fineStreak'])) {
            if ($o['win']) { $streak = 0; continue; }
            $streak++;
            if ($streak >= 2) {
                $out[] = ['type' => 'streak', 'label' => '两连败',
                          'matchId' => (int)$o['mid'], 'at' => (string)$o['t'], 'amount' => (float)$cfg['fine']];
                $streak = 0;   // 每满 2 场计一次，重新累计
            }
        }
    }
    return $out;
}

/**
 * 战队全交叉净胜赛视图：两队净胜榜 + N×N 对阵矩阵 + 进度。
 * 净胜口径（与赛事规则一致，按小局）：3-0 记 +3、3-1 记 +2、3-2 记 +1、2-3 记 −1、1-3 记 −2、0-3 记 −3，
 * 即 净胜 = 小局胜 − 小局负；两队全员净胜之和较高的一方胜出，相等即平局。
 * 每位选手的扣款明细（被零封 / 两连败）也在此算好，供奖金结算表直接使用。
 */
function vsroll_view($ev, $players, $m) {
    $umap  = users_map(load_users());
    $size  = vsroll_cfg($ev)['teamSize'];
    $ms    = (isset($m['list']) && is_array($m['list'])) ? $m['list'] : [];
    $meta  = (isset($m['meta']) && is_array($m['meta'])) ? $m['meta'] : [];
    $pcfg  = payout_norm($ev['payout'] ?? []);

    $vt = vs_teams_view($ev);
    $nameA = (string)($meta['teams']['A'] ?? ($vt[0]['name'] ?? 'A 队'));
    $nameB = (string)($meta['teams']['B'] ?? ($vt[1]['name'] ?? 'B 队'));

    /* 名册：优先用对阵生成时的快照；尚未生成对阵时按当前报名分队 */
    $roster = ['A' => [], 'B' => []];
    foreach (['A', 'B'] as $k) {
        $src = (isset($meta['roster'][$k]) && is_array($meta['roster'][$k]) && $meta['roster'][$k]) ? $meta['roster'][$k] : null;
        if ($src === null) {
            $src = [];
            foreach ($players['list'] as $r) {
                if (($r['status'] ?? '') !== 'approved' || slot_of($r) !== 'main') continue;
                if (strtoupper(trim((string)($r['team'] ?? ''))) === $k) $src[] = (int)$r['uid'];
            }
        }
        $roster[$k] = array_values(array_unique(array_map('intval', $src)));
    }

    /* 选手展示信息 */
    $pinfo = [];
    foreach ($players['list'] as $r) {
        $uid = (int)$r['uid'];
        $u   = isset($umap[$uid]) ? $umap[$uid] : null;
        $pinfo[$uid] = [
            'uid' => $uid,
            'nick' => $u ? display_name($u) : ('选手#' . $uid),
            'battletag' => (string)($r['battletag'] ?? ''),
        ];
    }
    $info = function ($uid) use (&$pinfo) {
        $uid = (int)$uid;
        if (!isset($pinfo[$uid])) $pinfo[$uid] = ['uid' => $uid, 'nick' => '选手#' . $uid, 'battletag' => ''];
        return $pinfo[$uid];
    };

    $idxA = []; foreach ($roster['A'] as $i => $u) $idxA[$u] = $i;
    $idxB = []; foreach ($roster['B'] as $i => $u) $idxB[$u] = $i;

    $rec = [];
    $ensure = function ($uid) use (&$rec, $info) {
        $uid = (int)$uid;
        if (!isset($rec[$uid])) {
            $p = $info($uid);
            $rec[$uid] = ['uid' => $uid, 'nick' => $p['nick'], 'battletag' => $p['battletag'],
                          'w' => 0, 'l' => 0, 'gw' => 0, 'gl' => 0, 'played' => 0, 'order' => []];
        }
        return $uid;
    };
    foreach (array_merge($roster['A'], $roster['B']) as $u) $ensure($u);

    $done = 0; $pending = 0; $disputed = 0;
    $cells = [];       // [A下标][B下标] => 格子
    foreach ($ms as $x) {
        $pa = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
        $pb = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
        if ($pa <= 0 || $pb <= 0) continue;
        /* 谁在 A 队：正常生成的场次 playerA 即 A 队，这里按名册兜底反向识别 */
        $aIsA = isset($idxA[$pa]) ? true : (isset($idxB[$pa]) ? false : true);
        $ua = $aIsA ? $pa : $pb;             // A 队选手
        $ub = $aIsA ? $pb : $pa;             // B 队选手
        $sa = $aIsA ? $x['scoreA'] : $x['scoreB'];
        $sb = $aIsA ? $x['scoreB'] : $x['scoreA'];
        $sa = ($sa === null) ? null : (int)$sa;
        $sb = ($sb === null) ? null : (int)$sb;
        $ensure($ua); $ensure($ub);

        $row = [
            'id' => (int)$x['id'], 'a' => (int)$ua, 'b' => (int)$ub,
            'scoreA' => $sa, 'scoreB' => $sb,
            'status' => (string)$x['status'],
            'winner' => ($x['winner'] !== null) ? (int)$x['winner'] : 0,
            'label' => (string)($x['label'] ?? ''),
        ];
        if ($x['status'] === 'confirmed' && $x['winner'] !== null) {
            $done++;
            $wn = (int)$x['winner'];
            $ls = ($wn === (int)$ua) ? (int)$ub : (int)$ua;
            $rec[$wn]['w']++; $rec[$ls]['l']++;
            $rec[(int)$ua]['played']++; $rec[(int)$ub]['played']++;
            $xa = ($sa === null) ? 0 : $sa;
            $xb = ($sb === null) ? 0 : $sb;
            $rec[(int)$ua]['gw'] += $xa; $rec[(int)$ua]['gl'] += $xb;
            $rec[(int)$ub]['gw'] += $xb; $rec[(int)$ub]['gl'] += $xa;
            $t = (string)($x['updated'] ?? ($x['time'] ?? ''));
            $rec[(int)$ua]['order'][] = ['t' => $t, 'win' => ($wn === (int)$ua), 'self' => $xa, 'oppScore' => $xb, 'mid' => (int)$x['id']];
            $rec[(int)$ub]['order'][] = ['t' => $t, 'win' => ($wn === (int)$ub), 'self' => $xb, 'oppScore' => $xa, 'mid' => (int)$x['id']];
        } elseif ($x['status'] === 'disputed') {
            $disputed++;
        } else {
            $pending++;
        }
        $ai = isset($idxA[(int)$ua]) ? $idxA[(int)$ua] : -1;
        $bi = isset($idxB[(int)$ub]) ? $idxB[(int)$ub] : -1;
        if ($ai >= 0 && $bi >= 0) $cells[$ai][$bi] = $row;
    }

    /* 队伍净胜（全员求和） */
    $mkTeam = function ($k, $name) use ($roster, $rec, $info, $size, $pcfg) {
        $members = []; $net = 0; $W = 0; $L = 0; $GW = 0; $GL = 0; $fineSum = 0; $fines = [];
        foreach ($roster[$k] as $uid) {
            $r = isset($rec[$uid]) ? $rec[$uid] : null;
            $f = $r ? vsroll_fines($r['order'], $pcfg) : [];
            $fs = 0; foreach ($f as $z) $fs += (float)$z['amount'];
            $m1 = [
                'uid' => (int)$uid,
                'nick' => $info($uid)['nick'],
                'battletag' => $info($uid)['battletag'],
                'w' => $r ? $r['w'] : 0, 'l' => $r ? $r['l'] : 0,
                'gw' => $r ? $r['gw'] : 0, 'gl' => $r ? $r['gl'] : 0,
                'net' => $r ? ($r['gw'] - $r['gl']) : 0,
                'played' => $r ? $r['played'] : 0,
                'fines' => $f, 'fineSum' => round($fs, 2),
            ];
            $m1['record'] = $m1['w'] . '胜' . $m1['l'] . '负';
            $net += $m1['net']; $W += $m1['w']; $L += $m1['l'];
            $GW += $m1['gw']; $GL += $m1['gl']; $fineSum += $fs;
            $fines = array_merge($fines, $f);
            $members[] = $m1;
        }
        return [
            'key' => $k, 'name' => $name,
            'net' => $net, 'w' => $W, 'l' => $L, 'gw' => $GW, 'gl' => $GL,
            'size' => count($roster[$k]), 'teamSize' => $size,
            'record' => $W . '胜' . $L . '负',
            'fineSum' => round($fineSum, 2),
            'fineCount' => count($fines),
            'members' => $members,
        ];
    };
    $ta = $mkTeam('A', $nameA);
    $tb = $mkTeam('B', $nameB);
    $leader = ($ta['net'] === $tb['net']) ? '' : ($ta['net'] > $tb['net'] ? 'A' : 'B');

    /* 对阵矩阵：行 = A 队成员，列 = B 队成员 */
    $cols = [];
    foreach ($roster['B'] as $bi => $uid) $cols[] = ['uid' => (int)$uid, 'nick' => $info($uid)['nick']];
    $matrix = [];
    foreach ($roster['A'] as $ai => $uid) {
        $cellsRow = [];
        foreach ($roster['B'] as $bi => $uid2) {
            $cellsRow[] = isset($cells[$ai][$bi]) ? $cells[$ai][$bi] : null;
        }
        $matrix[] = ['uid' => (int)$uid, 'nick' => $info($uid)['nick'], 'cells' => $cellsRow];
    }

    $total = count($ms);
    return [
        'format'    => 'vsroll',
        'teams'     => [$ta, $tb],
        'cols'      => $cols,
        'matrix'    => $matrix,
        'leader'    => $leader,
        'leaderName' => ($leader === 'A') ? $nameA : (($leader === 'B') ? $nameB : ''),
        'teamSize'  => $size,
        'total'     => $total, 'done' => $done, 'pending' => $pending, 'disputed' => $disputed,
        'finished'  => ($total > 0 && $done === $total && $pending === 0 && $disputed === 0),
        'netRule'   => '按小局净胜计分：3-0 记 +3、3-1 记 +2、3-2 记 +1、2-3 记 −1、1-3 记 −2、0-3 记 −3；两队全员净胜之和较高的一方胜出',
        'fineRule'  => '惩罚：被零封（一场一小局未胜）' . ($pcfg['fineSwept'] ? '、' : '（本场未启用）、')
                     . ($pcfg['fineStreak'] ? '两连败' : '（本场未启用）') . '，每次扣 ' . (float)$pcfg['fine'] . ' 元，扣款全部进入公共奖池',
    ];
}

/**
 * 奖金结算表：按「胜组 / 败组」分配总奖金，并为每组划出 MVP 单独奖金，
 * 再扣掉各人的惩罚（被零封 / 两连败）计入公共奖池。
 * 胜负未定（双方净胜相同或还没打完）时不产出金额，避免出现错误数字。
 */
function vs_payout_view($ev, $players, $m, $vs) {
    $cfg = payout_norm($ev['payout'] ?? []);
    if (empty($cfg['enabled'])) return null;
    if (!$vs) return null;

    $leader  = (string)$vs['leader'];
    $total   = (float)$cfg['total'];
    $potWin  = round($total * $cfg['winnerPct'] / 100, 2);
    $potLose = round($total - $potWin, 2);
    $mvpPct  = (int)$cfg['mvpPct'];

    $base = [
        'enabled'   => true,
        'settled'   => ($leader !== ''),
        'leader'    => $leader,
        'leaderName'=> (string)$vs['leaderName'],
        'total'     => $total,
        'winnerPct' => (int)$cfg['winnerPct'],
        'mvpPct'    => $mvpPct,
        'potWin'    => $potWin, 'potLose' => $potLose,
        'fine'      => (float)$cfg['fine'],
        'fineSwept' => $cfg['fineSwept'], 'fineStreak' => $cfg['fineStreak'],
        'teamSize'  => (int)$vs['teamSize'],
        'memo'      => $cfg['memo'],
        'pots' => [], 'rows' => [],
        'pool' => 0.0, 'paid' => 0.0, 'pendingMvp' => 0.0,
    ];
    if (!$vs['finished'] && $leader === '') {
        $base['notice'] = '比赛尚未全部结束（或双方净胜相同），暂不产生金额；全部场次出结果后自动结算。';
        return $base;
    }
    if ($leader === '') {
        $base['notice'] = '两队全员净胜完全相同（' . $vs['teams'][0]['net'] . '），无胜组 / 败组之分 → 请主办方确认加赛或协商分配后再发放。';
        return $base;
    }

    $pool = 0.0; $paid = 0.0; $pendingMvp = 0.0;
    $pots = []; $rows = [];
    foreach ($vs['teams'] as $t) {
        $k       = $t['key'];
        $isWin   = ($k === $leader);
        $pot     = $isWin ? $potWin : $potLose;
        $mvpAmt  = round($pot * $mvpPct / 100, 2);
        $rest    = round($pot - $mvpAmt, 2);
        $n       = count($t['members']);
        $share   = $n > 0 ? floor(($rest / $n) * 100) / 100 : 0;    // 每人基础份额（分位向下取整，余额进公共池）
        $residual = round($rest - $share * $n, 2);
        $pool   += $residual;

        $mvpUid = (int)($k === 'A' ? $cfg['mvpA'] : $cfg['mvpB']);
        $hasMvp = false;
        foreach ($t['members'] as $mm) { if ((int)$mm['uid'] === $mvpUid) { $hasMvp = true; break; } }
        if (!$hasMvp) { $mvpUid = 0; $pendingMvp += $mvpAmt; }

        $pots[] = [
            'key' => $k, 'name' => $t['name'], 'group' => $isWin ? 'win' : 'lose',
            'pot' => $pot, 'mvpAmount' => $mvpAmt, 'share' => $share,
            'members' => $n, 'mvpUid' => $mvpUid, 'mvpPending' => ($mvpUid === 0),
            'net' => $t['net'], 'record' => $t['record'],
        ];

        foreach ($t['members'] as $mm) {
            $fine = 0.0;
            foreach (($mm['fines'] ?? []) as $z) $fine += (float)$z['amount'];
            $fine = round($fine, 2);
            $isMvp = ($mvpUid > 0 && (int)$mm['uid'] === $mvpUid);
            $amt = round($share + ($isMvp ? $mvpAmt : 0) - $fine, 2);
            $pool += $fine; $paid += $amt;
            $rows[] = [
                'uid' => (int)$mm['uid'], 'nick' => $mm['nick'], 'battletag' => $mm['battletag'],
                'team' => $k, 'teamName' => $t['name'], 'group' => $isWin ? 'win' : 'lose',
                'net' => (int)$mm['net'], 'record' => $mm['record'],
                'share' => $share, 'mvp' => $isMvp ? $mvpAmt : 0, 'isMvp' => $isMvp,
                'fine' => $fine, 'fines' => ($mm['fines'] ?? []),
                'amount' => $amt,
            ];
        }
    }
    /* 金额从高到低：先按组（胜组在前），再按实得 */
    usort($rows, function ($p, $q) {
        if ($p['group'] !== $q['group']) return ($p['group'] === 'win') ? -1 : 1;
        if ($p['amount'] !== $q['amount']) return ($q['amount'] > $p['amount']) ? 1 : -1;
        return (int)$p['uid'] - (int)$q['uid'];
    });

    $base['pots'] = $pots;
    $base['rows'] = $rows;
    $base['pool'] = round($pool, 2);
    $base['paid'] = round($paid, 2);
    $base['pendingMvp'] = round($pendingMvp, 2);
    $over = [];
    foreach ($rows as $r) { if ($r['amount'] < 0) $over[] = $r['nick'] . '（应补 ' . abs($r['amount']) . ' 元）'; }
    $base['overdrawn'] = $over;
    $base['notice'] = ($pendingMvp > 0 ? '每组奖金的 ' . $mvpPct . '% 为 MVP 单独奖金，请先指定两组 MVP。' : '')
        . ($base['pool'] > 0 ? '公共奖池（惩罚扣款累计）：' . $base['pool'] . ' 元，用于赛后群内发红包抽奶茶。' : '')
        . ($over ? '注意：以下选手扣款已超过其应得奖金 —— ' . implode('、', $over) : '');
    return $base;
}

/* ============ 同战队规避（站点级：抽签时尽量不让同一战队的人互相对上）============
 * 配置：data/clan.json  { enabled, names[], aliases{}, updated }
 *   names   = 战队名清单（如 地表 / 雾都 / 啤酒屋）。
 *   aliases = 别名表：{别名 => 正式名}，例如 {"酒屋":"啤酒屋","WDG":"雾都"} ——
 *             名字里出现「酒屋」的人同样算作「啤酒屋」，「WDG」的人同样算作「雾都」。
 * 判定：按「比赛以战网 ID 为准」的优先级，依次看 报名战网 ID → 昵称 → 用户名，
 *       只要其中一项「包含」清单里的某个名称（含别名），即视为该战队成员；
 *       同时命中多个时取「最长的那个」，避免短名误抢长名。
 * 作用：单败 / 双败 / 分组赛生成对阵时先重排抽签顺序，让「相邻两位」尽量不同战队 ——
 *       而三种赛制的首轮配对都是按顺序各取两位，因此这一步即可规避绝大多数同战队内战。
 * 局限：某战队人数超过参赛总数的一半时，数学上无法完全规避，此时按「尽量少」处理，
 *       生成对阵后的提示里会告知实际内战场数。
 */

/* 默认关闭：需要规避同战队内战时，由主办方在后台「同战队规避」页签里手动开启 */
function clan_default() { return ['enabled' => false, 'names' => [], 'aliases' => [], 'text' => '', 'updated' => '']; }

/** 由 names / aliases 反推一段可编辑文本（别名写成「别名=正式名」一行）——仅在没存原始 text 时兜底 */
function clan_text_of($cfg) {
    $lines = [];
    foreach ((array)($cfg['names'] ?? []) as $n) $lines[] = (string)$n;
    foreach ((array)($cfg['aliases'] ?? []) as $k => $v) $lines[] = $k . '=' . $v;
    return implode("\n", $lines);
}

function clan_norm($d) {
    if (!is_array($d)) $d = [];
    $def = clan_default();
    foreach ($def as $k => $v) { if (!array_key_exists($k, $d)) $d[$k] = $v; }
    $names = [];
    foreach ((array)$d['names'] as $n) {
        $n = trim((string)$n);
        if ($n === '' || mb_strlen($n) > 20) continue;
        if (in_array($n, $names, true)) continue;
        $names[] = $n;
        if (count($names) >= 80) break;
    }
    /* 别名：酒屋=啤酒屋 → 命中「酒屋」时归到「啤酒屋」；正式名会自动补进清单 */
    $al = [];
    if (is_array($d['aliases'])) {
        foreach ($d['aliases'] as $k => $v) {
            $k = trim((string)$k); $v = trim((string)$v);
            if ($k === '' || $v === '' || $k === $v) continue;
            if (mb_strlen($k) > 20 || mb_strlen($v) > 20) continue;
            $al[$k] = $v;
            if (!in_array($v, $names, true) && count($names) < 80) $names[] = $v;
        }
    }
    $d['names']   = $names;
    $d['aliases'] = $al;
    $d['enabled'] = !empty($d['enabled']);
    /* 原样保留主办方输入的整段文本：保存后重新打开界面与刚才输入完全一致，
       不会再因为「去重 / 别名归一 / 超长丢弃」而看起来像被改回原来的内容。
       只有没存过 text（旧数据 / 由接口按 names 写入）时才按 names+aliases 反推一段。 */
    $d['text']    = array_key_exists('text', $d) ? (string)$d['text'] : '';
    if ($d['text'] === '') $d['text'] = clan_text_of($d);
    $d['updated'] = (string)($d['updated'] ?? '');
    return $d;
}

function load_clan() { return clan_norm(json_read($GLOBALS['clanFile'], null)); }

function save_clan($d) {
    $dir = dirname($GLOBALS['clanFile']);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    return json_write($GLOBALS['clanFile'], clan_norm($d));
}

/** 文本里命中的战队名（无则 ''）；多个命中时取最长的，避免短名误抢长名；命中别名时归到正式名 */
function clan_of_text($hay, $names, $aliases = []) {
    /* 归一：全角＃/全角空格/空白 → 半角，避免「大神丨清风三七＃5121」因写法不同而认不出来 */
    $norm = function ($s) {
        $s = mb_strtolower(trim((string)$s));
        return str_replace(['＃', '﹟', '　', ' ', "\t", "\r", "\n"], ['#', '#', '', '', '', '', ''], $s);
    };
    $hay = $norm($hay);
    if ($hay === '') return '';
    $aliases = is_array($aliases) ? $aliases : [];
    $best = ''; $len = 0;
    foreach (array_merge((array)$names, array_keys($aliases)) as $n) {
        $nl = $norm($n);
        if ($nl === '') continue;
        if (mb_strpos($hay, $nl) !== false && mb_strlen($n) > $len) { $best = (string)$n; $len = mb_strlen($n); }
    }
    if ($best === '') return '';
    foreach ($aliases as $k => $v) {
        if ($norm($k) === $norm($best)) return (string)$v;
    }
    return $best;
}

/**
 * 某位选手所属战队。按「比赛以战网 ID 为准」的惯例分优先级判定：
 *   ① 报名填写的战网 ID（无报名记录时用账号里保存的战网 ID）
 *   ② 昵称（很多人的昵称就是战网 ID）
 *   ③ 用户名
 * 只要高优先级那一项里就能认出战队，就以它为准，避免昵称与战网 ID 前缀不一致时判到别的战队。
 */
function clan_of_uid($uid, $players, $umap, $names, $aliases = []) {
    $uid = (int)$uid;
    $bt = '';
    foreach ($players['list'] as $r) {
        if ((int)$r['uid'] === $uid) { $bt = (string)($r['battletag'] ?? ''); break; }
    }
    $u = isset($umap[$uid]) ? $umap[$uid] : null;
    if ($bt === '' && $u) $bt = (string)($u['bt'] ?? '');
    $k = clan_of_text($bt, $names, $aliases);
    if ($k !== '') return $k;
    if ($u) {
        $k = clan_of_text(display_name($u), $names, $aliases);
        if ($k !== '') return $k;
        $k = clan_of_text((string)($u['u'] ?? ''), $names, $aliases);
        if ($k !== '') return $k;
    }
    return '';
}

/**
 * 同战队规避重排：返回新的 uid 顺序，把每个战队（含「无战队」散人）都按人数比例
 * 均匀摊到整张签表上 —— 既让「相邻两位」尽量不同战队（规避首轮内战），
 * 又不会让某个战队整片挤进同一个半区。
 *
 * 旧实现是「贪心：每次取剩余最多的战队」+「散人只在没战队可排时才补位」，
 * 结果所有战队成员被排到抽签顺序最前面、散人全部垫底 —— 战队会成片涌入上半区
 * （第七届清风杯实测：清风 34 人 100% 落在上半区，下半区几乎全是散人）。
 * 现改为：各组第 i 人放到归一化位置 (i+0.5)/组人数，再按位置整体排序合并。
 *
 * $stat 回传统计：same 同类相邻对数 / pairs 总对数 / max 最大战队人数 / counts 各战队人数 / partial 是否无法完全规避。
 */
function clan_anti_shuffle($uids, $players, $umap, $cfg, &$stat = null) {
    $uids    = array_values(array_map('intval', $uids));
    $names   = (isset($cfg['names']) && is_array($cfg['names'])) ? $cfg['names'] : [];
    $aliases = (isset($cfg['aliases']) && is_array($cfg['aliases'])) ? $cfg['aliases'] : [];
    $stat  = ['same' => 0, 'pairs' => 0, 'max' => 0, 'counts' => [], 'partial' => false, 'clans' => 0];
    $total = count($uids);
    if ($total === 0) return $uids;
    if (empty($cfg['enabled']) || (!$names && !$aliases)) { shuffle($uids); return $uids; }

    /* ① 分组：有战队的按战队分组；无战队的散人并成一组，与各战队一起参与均匀铺开 */
    $flexKey = "\0flex";
    $clan    = [];              // uid => 战队（'' = 散人）
    $groups  = [];              // 组 key => [uid...]
    $order   = [];              // 组的出现顺序（保持稳定）
    foreach ($uids as $uid) {
        $k = clan_of_uid($uid, $players, $umap, $names, $aliases);
        $clan[$uid] = $k;
        $gk = ($k === '') ? $flexKey : $k;
        if (!isset($groups[$gk])) { $groups[$gk] = []; $order[] = $gk; }
        $groups[$gk][] = $uid;
    }
    foreach ($order as $gk) shuffle($groups[$gk]);            // 各组内部随机
    foreach ($order as $gk) {
        if ($gk === $flexKey) continue;
        $stat['counts'][$gk] = count($groups[$gk]);
        $stat['max'] = max($stat['max'], $stat['counts'][$gk]);
    }
    $stat['clans'] = count($stat['counts']);
    if ($stat['max'] * 2 > $total) $stat['partial'] = true;   // 某战队超过半数：不可能完全规避

    /* ② 均匀展开：每组第 i 人放到归一化位置 (i+0.5)/组人数，再整体按位置排序。
          这样每个战队（含散人）都会从签表头到尾均匀出现，不会被塞到同一段。 */
    $items = [];
    $seq = 0;
    foreach ($order as $gk) {
        $c = count($groups[$gk]);
        foreach ($groups[$gk] as $i => $uid) $items[] = [($i + 0.5) / $c, $seq++, $uid];
    }
    usort($items, function ($x, $y) {
        if ($x[0] == $y[0]) return $x[1] - $y[1];             // 位置相同按原始顺序稳定排列
        return ($x[0] < $y[0]) ? -1 : 1;
    });
    $out = [];
    foreach ($items as $it) $out[] = $it[2];

    /* ③ 相邻同类修正：均匀展开后同战队基本不会相邻；若仍有（多出现在某队人数过半时），
          在不破坏其它相邻关系的前提下尽力换开。 */
    for ($i = 0; $i + 1 < $total; $i++) {
        $a = $clan[$out[$i]];
        if ($a === '' || $clan[$out[$i + 1]] !== $a) continue;
        for ($j = $i + 2; $j < $total; $j++) {
            $b = $clan[$out[$j]];
            if ($b === $a) continue;                                        // 换过来还是同类 → 无意义
            if ($i + 2 < $total && $clan[$out[$i + 2]] === $b) continue;     // 会把右邻挤成同类
            if ($j > $i + 2 && $clan[$out[$j - 1]] === $a) continue;         // 会把左邻挤成同类
            if ($j + 1 < $total && $clan[$out[$j + 1]] === $a) continue;     // 会把右邻挤成同类
            $t = $out[$i + 1]; $out[$i + 1] = $out[$j]; $out[$j] = $t;
            break;
        }
    }

    /* 统计首轮同类内战对数（相邻两位 = 首轮对手） */
    $stat['pairs'] = intdiv($total, 2);
    for ($i = 0; $i + 1 < $total; $i += 2) {
        $ka = $clan[$out[$i]];
        if ($ka === '') continue;
        if ($ka === $clan[$out[$i + 1]]) $stat['same']++;
    }
    return $out;
}

/** 按「同战队规避」配置重排抽签顺序（供单败 / 双败 / 分组赛三处生成器统一调用） */
function clan_shuffle_uids($uids, $stat = null) {
    $cfg = load_clan();
    return clan_anti_shuffle($uids, load_players(), users_map(load_users()), $cfg, $stat);
}

/** 生成对阵后的一句话提示（未启用 / 无战队名时返回 ''） */
function clan_note($res) {
    $c = isset($res['clan']) ? $res['clan'] : null;
    if (!$c || empty($c['pairs'])) return '';
    if (empty($c['clans'])) return '';
    $t = '　|　同战队规避：首轮 ' . $c['pairs'] . ' 场中同类对战 <b>' . $c['same'] . '</b> 场';
    $parts = [];
    foreach ($c['counts'] as $k => $v) $parts[] = $k . ' ' . $v . ' 人';
    if ($parts) $t .= '（' . implode('、', array_slice($parts, 0, 8)) . (count($parts) > 8 ? ' 等' : '') . '）';
    if (!empty($c['partial'])) $t .= '；<span style="color:var(--red)">有战队人数超过半数，无法完全规避</span>';
    return $t;
}

/** 站点级配置视图：清单 + 在当前赛事已通过正选里的命中统计（便于核对清单是否写对） */
function clan_view() {
    $cfg     = load_clan();
    $ev      = load_event();
    $players = load_players();
    $umap    = users_map(load_users());
    $uids    = [];
    foreach ($players['list'] as $r) {
        if (($r['status'] ?? '') !== 'approved' || slot_of($r) !== 'main') continue;
        $uids[] = (int)$r['uid'];
    }
    $counts = []; $none = 0;
    foreach ($uids as $uid) {
        $k = clan_of_uid($uid, $players, $umap, $cfg['names'], $cfg['aliases']);
        if ($k === '') { $none++; continue; }
        $counts[$k] = (isset($counts[$k]) ? $counts[$k] : 0) + 1;
    }
    $probe = [];
    foreach ($cfg['names'] as $n) $probe[] = ['name' => $n, 'count' => (int)(isset($counts[$n]) ? $counts[$n] : 0)];
    $alOut = [];
    foreach ($cfg['aliases'] as $k => $v) {
        $c = 0;      // 单独统计「只靠这条别名才认出来」的人数，便于核对别名是否写对
        foreach ($uids as $uid) {
            if (clan_of_uid($uid, $players, $umap, [], [$k => $v]) !== $v) continue;   // 不含该别名
            if (clan_of_uid($uid, $players, $umap, $cfg['names'], []) === '') $c++;    // 且不含任何正式名
        }
        $alOut[] = ['from' => $k, 'to' => $v, 'count' => $c];
    }
    return [
        'enabled' => $cfg['enabled'],
        'names'   => $cfg['names'],
        'aliases' => $alOut,
        'text'    => (string)($cfg['text'] ?? clan_text_of($cfg)),   // 原样文本：界面据此回显
        'updated' => $cfg['updated'],
        'event'   => ['name' => (string)$ev['name'], 'approved' => count($uids)],
        'probe'   => $probe,
        'none'    => $none,
        'total'   => count($uids),
    ];
}

function find_user_by_name($users, $name) {
    $n = mb_strtolower($name);
    foreach ($users['users'] as $u) {
        if (mb_strtolower($u['u']) === $n) return $u;
    }
    return null;
}

function find_user_by_id($users, $id) {
    foreach ($users['users'] as $u) {
        if ((int)$u['id'] === (int)$id) return $u;
    }
    return null;
}

function load_event() {
    global $eventFile;
    $d = json_read($eventFile, []);
    $def = [
        'name' => '未命名赛事',
        'subtitle' => '炉石传说标准模式民间赛事',
        'organizer' => '赛事组委会',
        'contact' => '',
        'place' => '',                // 比赛地点（留空表示线上赛，前端展示为「线上赛」）
        'notice' => '',
        'intro' => '',
        'rules' => '',
        'bestOf' => 3,                // 默认单场赛制 BO（bestOfs 为空时所有轮次使用它）
        'bestOfs' => [],              // 分轮自定义 BO（第 1 轮起），如 [3,3,5] = 第1/2轮BO3、第3轮起BO5
        'deckRule' => 'free',         // 卡组模式：free 常规 / conquest 征服 / kof KOF
        'deckCount' => 4,             // 每方自备职业数（用于赛制说明）
        'banEnabled' => false,        // 职业 Ban：每场双方各禁用对方 1 个职业，双方提交后互相公开（旧字段，仅供参考）
        'banStartRound' => 1,         // 职业 Ban 自第几轮起启用（旧字段，仅供参考）
        'rounds' => [],               // 分轮配置表（逐轮行，第 i 行 = 第 i+1 轮）：[{mode:''沿用全局/free/conquest/kof, cc:出场职业数, bo:赛制BO, ban:是否Ban}]
        'regLimit' => 0,              // 正选人数上限：0 表示不限制（达到上限后报名自动截止）
        'subLimit' => 0,              // 替补名额：0 = 不设替补；正选满后继续报名的人进入替补席
        'regOpen' => true,
        'regOpenAt' => '',            // 报名定时开放时间（如 "2026-09-07 19:00"）：到达后自动开放，无需人工开启
        'regPass' => '',              // 内部报名密码（bcrypt 哈希，永不回传前端）：非空时报名必须输入
        'regPassHint' => '',          // 报名密码提示文案（公开，例如"口令请找群管理领取"）
        'autoApprove' => true,
        'regDeadline' => '',
        'regDeadlineNote' => '',
        'format' => 'single',         // 对阵赛制：single 单败淘汰 / double 双败淘汰（胜者组+败者组）/ grouped 分组双败（小组赛+决赛日）/ vsroll 战队全交叉净胜赛
        'reportMode' => 'winner',     // 成绩上报方式：winner 仅胜者上报（上报即生效）/ both 双方上报比对
        'gfReset' => true,            // 双败专属：败者组冠军赢下总决赛首战后是否进行“决胜局”（标准双败重置），true 标准双败
        'stage' => 'signup',          // signup / active / finished
        'round' => 0,
        'champion' => null,
        'groups' => [],               // 赛事交流群：[{type:'wx'|'qq', name, id}]
        'updated' => '',
    ];
    foreach ($def as $k => $v) {
        if (!array_key_exists($k, $d)) $d[$k] = $v;
    }
    $d['bestOf'] = (int)$d['bestOf'];
    if (!in_array($d['bestOf'], [1, 3, 5, 7], true)) $d['bestOf'] = 3;
    $ok = [];
    if (is_array($d['bestOfs'])) {
        foreach ($d['bestOfs'] as $bo) { $bo = (int)$bo; if (in_array($bo, [1, 3, 5, 7], true)) $ok[] = $bo; }
    }
    $d['bestOfs'] = $ok;
    if (!in_array($d['deckRule'], ['free', 'conquest', 'kof'], true)) $d['deckRule'] = 'free';
    $d['deckCount'] = max(1, min(6, (int)$d['deckCount']));
    $d['banEnabled'] = !empty($d['banEnabled']);
    $d['banStartRound'] = max(1, min(16, (int)($d['banStartRound'] ?? 1)));
    $d['rounds'] = normalize_rounds($d['rounds'] ?? []);
    if (!in_array($d['format'] ?? 'single', ['single', 'double', 'grouped', 'roundtable', 'mixed', 'vsroll'], true)) $d['format'] = 'single';
    $d['vsRoll'] = vsroll_cfg($d);                    // 战队全交叉净胜赛：每队人数
    $d['payout'] = payout_norm($d['payout'] ?? []);   // 奖金结算参数
    if (!in_array($d['reportMode'] ?? 'winner', ['both', 'winner'], true)) $d['reportMode'] = 'winner';
    if (!in_array($d['cardScope'] ?? 'all', ['all', 'final8', 'final4'], true)) $d['cardScope'] = 'all';
    $d['cardEnabled'] = !empty($d['cardEnabled']);     // 选手卡（选手自助介绍卡）：按赛事开关，默认关闭
    $d['gfReset'] = !empty($d['gfReset']);
    $d['regLimit'] = max(0, min(2048, (int)$d['regLimit']));
    $d['regPass'] = (string)($d['regPass'] ?? '');           // 哈希值，不回传
    $d['regPassHint'] = trim((string)($d['regPassHint'] ?? ''));
    return $d;
}

function save_event($ev) {
    global $eventFile;
    return json_write($eventFile, $ev);
}

/* ============ 分轮配置表（比赛模式 / 职业数 / BO / Ban 逐轮设置） ============ */

/** 规范化分轮配置：新格式为「逐轮数组」，第 i 行即第 i+1 轮 {mode, cc, bo, ban}；
 *  mode ∈ {''(沿用全局), free, conquest, kof}，bo∈{1,3,5,7}。
 *  兼容旧「区间格式」{end,bo,cc,ban}：自动展开为逐轮行（end=0 视为覆盖到第 32 轮）。 */
function normalize_rounds($rounds) {
    $ok = [];
    if (!is_array($rounds)) return $ok;
    $items = array_slice($rounds, 0, 32);
    // 检测旧区间格式（含 end 键）→ 展开为逐轮行
    $legacy = false;
    foreach ($items as $r) {
        if (is_array($r) && array_key_exists('end', $r)) { $legacy = true; break; }
    }
    if ($legacy) {
        $expanded = [];
        $prevEnd = 0;
        foreach ($items as $r) {
            if (!is_array($r)) continue;
            $bo = (int)($r['bo'] ?? 0);
            if (!in_array($bo, [1, 3, 5, 7], true)) continue;
            $cc = max(1, min(6, (int)($r['cc'] ?? 4)));
            $ban = !empty($r['ban']);
            $end = (int)($r['end'] ?? 0);
            if ($end < 0) $end = 0;
            if ($end > 0 && $end <= $prevEnd) $end = $prevEnd + 1;
            $stop = ($end === 0) ? 32 : $end;
            for ($i = $prevEnd + 1; $i <= $stop; $i++) {
                $expanded[] = ['mode' => '', 'cc' => $cc, 'bo' => $bo, 'ban' => $ban];
            }
            if ($end === 0) break;
            $prevEnd = $end;
        }
        $items = $expanded;
    }
    foreach ($items as $r) {
        if (!is_array($r)) continue;
        $mode = (string)($r['mode'] ?? '');
        if (!in_array($mode, ['free', 'conquest', 'kof'], true)) $mode = '';
        $cc = max(1, min(6, (int)($r['cc'] ?? 4)));
        $bo = (int)($r['bo'] ?? 0);
        if (!in_array($bo, [1, 3, 5, 7], true)) continue;
        $ok[] = ['mode' => $mode, 'cc' => $cc, 'bo' => $bo, 'ban' => !empty($r['ban'])];
    }
    return $ok;
}

/** 分轮配置表（已规范化，逐轮数组：第 i 行 = 第 i+1 轮） */
function rounds_list($ev) {
    return is_array($ev['rounds'] ?? null) ? $ev['rounds'] : [];
}

/** 查某轮所属的配置行（逐轮索引；配置行数不足时沿用最后一行），无配置返回 null */
function round_config($ev, $round) {
    // 圆桌赛：没有逐轮表，按阶段序号落在「圆桌段」还是「出线赛段」取对应赛制
    if (($ev['format'] ?? 'single') === 'roundtable') return rt_round_config($ev, $round);
    $round = max(1, (int)$round);
    $rows = rounds_list($ev);
    if (!$rows) return null;
    if (isset($rows[$round - 1])) return $rows[$round - 1];
    return end($rows);   // 超出配置行数 → 沿用最后一行的配置
}

/** 某轮的卡组规则（比赛模式）：优先读该轮行 mode，未指定则用全局 deckRule */
function round_rule($ev, $round) {
    $cfg = round_config($ev, $round);
    if ($cfg && !empty($cfg['mode'])) return $cfg['mode'];
    return (string)$ev['deckRule'];
}

/* ================= 赞助（收款码 + 人工核对） ================= */

function load_sponsors() {
    global $sponsorsFile;
    return json_read($sponsorsFile, ['seq' => 0, 'list' => []]);
}

function save_sponsors($d) {
    global $sponsorsFile;
    return json_write($sponsorsFile, $d);
}

function sponsor_recipient_by_id($sponsors, $id) {
    foreach ($sponsors['list'] as $r) {
        if ((int)$r['id'] === (int)$id) return $r;
    }
    return null;
}

function load_sponsor() {
    global $sponsorFile;
    $d = json_read($sponsorFile, []);
    $def = [
        'open' => false,       // 本场是否开放赞助
        'notice' => '',        // 选手端说明文案
        'min' => 1,            // 最低金额（元）
        'wallOpen' => true,    // 赞助墙（选手端）是否展示已确认记录
        'showNote' => true,    // 是否展示留言
        'recipients' => [],    // 本场启用的收款人 id
        'seq' => 0,
        'list' => [],          // 流水
    ];
    foreach ($def as $k => $v) {
        if (!array_key_exists($k, $d)) $d[$k] = $v;
    }
    return $d;
}

function save_sponsor($d) {
    global $sponsorFile;
    return json_write($sponsorFile, $d);
}

/**
 * 金额规范化为保留两位小数的字符串（如 "10.00"）。
 * 只做格式化：负数按 0 处理。
 * 最小金额校验由各业务入口负责（赞助金额 ≥ min、提现 ≥ minPayout 等），
 * 这里若把 0 抬成 0.01，会让「报名赏金 0 元」「资金赞助 0 元」误显示为 ¥0.01。
 */
function money_fmt($n) {
    $n = (float)$n;
    if ($n < 0) $n = 0;
    if ($n > 100000) $n = 100000;
    return number_format(round($n, 2), 2, '.', '');
}

function sponsor_flow_by_id($sp, $id) {
    foreach ($sp['list'] as $i => $f) {
        if ((int)$f['id'] === (int)$id) return $i;
    }
    return -1;
}

function method_label($m) {
    return $m === 'wx' ? '微信' : ($m === 'ali' ? '支付宝' : $m);
}

/** 选手侧公开赞助视图 */
function sponsor_public_view() {
    $cfg = load_sponsor();
    $sponsors = load_sponsors();
    $uid = logged_uid();
    $view = [
        'open' => (bool)$cfg['open'],
        'notice' => $cfg['notice'],
        'min' => (float)$cfg['min'],
        'wallOpen' => (bool)$cfg['wallOpen'],
        'showNote' => (bool)$cfg['showNote'],
        'wall' => [],
        'recipients' => [],
        'mine' => [],
    ];
    if ($cfg['open']) {
        // 本场启用的收款人（公开二维码图片本身可分享）
        $view['recipients'] = array_values(array_filter(array_map(function ($rid) use ($sponsors) {
            $r = sponsor_recipient_by_id($sponsors, $rid);
            if (!$r) return null;
            return [
                'id' => (int)$r['id'],
                'name' => $r['name'],
                'note' => $r['note'],
                'wxQr' => $r['wxQr'] ?? '',
                'aliQr' => $r['aliQr'] ?? '',
            ];
        }, (array)$cfg['recipients']), function ($x) { return $x !== null; }));
    }
    if ($cfg['wallOpen']) {
        $users = load_users();
        $umap = users_map($users);
        // 按赞助人累计已确认金额（匿名不参与累计），用于赞助墙分档徽章
        $totals = [];
        foreach ($cfg['list'] as $f) {
            if (($f['type'] ?? 'money') === 'item') continue;
            if ($f['status'] !== 'confirmed' || !empty($f['anon'])) continue;
            $totals[(int)$f['uid']] = ($totals[(int)$f['uid']] ?? 0.0) + (float)($f['amount'] ?? 0);
        }
        $sponsor_level = function ($amt) {
            if ($amt >= 1000) return 'diamond';
            if ($amt >= 300) return 'gold';
            if ($amt >= 100) return 'silver';
            return 'bronze';
        };
        $wall = [];
        $moneyCount = 0;
        $itemCount = 0;
        $totalMoney = 0.0;
        foreach ($cfg['list'] as $f) {
            if ($f['status'] !== 'confirmed') continue;
            $type = ($f['type'] ?? 'money') === 'item' ? 'item' : 'money';
            if ($type === 'item') {
                // 实物 / 礼品赞助
                $itemCount++;
                $wall[] = [
                    'type' => 'item',
                    'nick' => $f['sponsorName'] ?? '爱心赞助',
                    'itemName' => $f['itemName'] ?? '',
                    'itemDesc' => $f['itemDesc'] ?? '',
                    'qty' => (int)($f['qty'] ?? 1),
                    'img' => $f['img'] ?? '',
                    'avatar' => $f['avatar'] ?? '',
                    'time' => $f['time'],
                ];
                continue;
            }
            $moneyCount++;
            $totalMoney += (float)($f['amount'] ?? 0);
            $u = isset($umap[(int)$f['uid']]) ? $umap[(int)$f['uid']] : null;
            $nick = $u ? display_name($u) : '选手#' . $f['uid'];
            $anon = !empty($f['anon']);
            if ($anon) $nick = '匿名支持者';
            $item = [
                'type' => 'money',
                'nick' => $nick,
                'amount' => $f['amount'],
                'avatar' => $f['avatar'] ?? '',
                'time' => $f['time'],
            ];
            if (!$anon) $item['level'] = $sponsor_level($totals[(int)$f['uid']]);
            if (!empty($cfg['showNote'])) $item['note'] = $f['note'] ?? '';
            $wall[] = $item;
        }
        usort($wall, function ($a, $b) { return strcmp($b['time'], $a['time']); });
        $view['wall'] = array_slice($wall, 0, 100);
        $view['moneyCount'] = $moneyCount;
        $view['itemCount'] = $itemCount;
        $view['totalMoney'] = money_fmt($totalMoney);
    }
    if ($uid) {
        foreach (array_reverse($cfg['list']) as $f) {
            if ((int)$f['uid'] !== (int)$uid) continue;
            $view['mine'][] = [
                'id' => (int)$f['id'],
                'amount' => $f['amount'],
                'method' => $f['method'],
                'methodLabel' => method_label($f['method']),
                'recipientName' => $f['recipientName'] ?? '',
                'status' => $f['status'],
                'time' => $f['time'],
            ];
        }
    }
    return $view;
}

/* ================= 奖池 / 赏金榜 / 败者提现 / 礼品赞助 ================= */

function bounty_defaults() {
    return [
        'enabled' => false,
        'perEntry' => 0,            // 报名赏金（每人）
        'extra' => 0,               // 主办方追加 / 补齐
        'likeAsPool' => false,      // 奖池金额与 B 站点赞数一致
        'likeUrl' => '',
        'likeCount' => 0,
        'likeAuto' => false,        // 自动抓取 B 站点赞数
        'likeFetchedAt' => '',
        'mode' => 'steal',          // steal 掠夺制 / fixed 固定制
        'winTakePct' => 80,         // 掠夺制：胜者夺取败者赏金比例
        'minPayout' => 5,           // 起提金额
        'quitKeepPct' => 0,         // 弃赛离场保留比例
        'perWin' => 0,              // 固定制：每胜一场奖励
        'initBounty' => 0,          // 手动指定每人初始赏金（0 = 奖池均分）
    ];
}

function load_bounty($ev) {
    $b = (isset($ev['bounty']) && is_array($ev['bounty'])) ? array_merge(bounty_defaults(), $ev['bounty']) : bounty_defaults();
    $b['enabled'] = !empty($b['enabled']);
    $b['likeAsPool'] = !empty($b['likeAsPool']);
    $b['likeAuto'] = !empty($b['likeAuto']);
    $b['perEntry'] = max(0, (float)$b['perEntry']);
    $b['extra'] = max(0, (float)$b['extra']);
    $b['likeCount'] = max(0, (int)$b['likeCount']);
    $b['likeUrl'] = trim((string)$b['likeUrl']);
    $b['likeFetchedAt'] = (string)$b['likeFetchedAt'];
    $b['mode'] = ($b['mode'] === 'fixed') ? 'fixed' : 'steal';
    $b['winTakePct'] = max(0, min(100, (int)$b['winTakePct']));
    $b['minPayout'] = max(0, (float)$b['minPayout']);
    $b['quitKeepPct'] = max(0, min(100, (int)$b['quitKeepPct']));
    $b['perWin'] = max(0, (float)$b['perWin']);
    $b['initBounty'] = max(0, (float)$b['initBounty']);
    $b['loserKeepPct'] = 100 - $b['winTakePct'];
    return $b;
}

function load_payouts() {
    return json_read($GLOBALS['payoutsFile'], ['seq' => 0, 'list' => []]);
}

function save_payouts($d) {
    return json_write($GLOBALS['payoutsFile'], $d);
}

/* ================= 抽奖（抽签号 + 可复算随机开奖） =================
 * 数据文件：data/events/{slug}/lottery.json
 *
 * 支持「多轮次」：一场赛事可以有预热抽奖 / 比赛期间抽奖 / 赛后抽奖等任意多轮，
 * 每一轮独立拥有标题、说明、奖项、开奖时间以及自己的一套抽签号（领取记录），
 * 因此新一轮的抽签号会重新分配 / 重新领取，不会与上一轮混在一起。
 * 文件结构：
 *   { "seq": 轮次 id 自增, "activeId": 当前轮次 id, "rounds": [ {轮次配置}, ... ] }
 * 旧版「单轮」文件（顶层直接放轮次字段）读取时自动迁移成第 1 轮，原有奖项与开奖记录不丢。
 *
 * 每轮的核心思路：
 *   1. 每位已通过报名的选手都有「基础抽签号」，保证人人都有机会；
 *   2. 按战绩排行名次给走得更远的选手额外加号（战绩激励），单人不超过上限；
 *   3. 主办方可对个别选手手动调整号数（覆盖自动结果）；
 *   4. 抽签号会实体化成「具体号码」并公示：
 *        · auto  模式 —— 系统按规则分配（号码 1..N 连续），选手只需查看；
 *        · claim 模式 —— 选手在赛事页自己领号（随机抽号 / 自己填号，先到先得）；
 *   5. 开奖用 mt_srand(seed) + mt_rand 生成，随机种子与号码池一并存盘公示，
 *      任何人拿同一种子即可复算出相同中奖名单（公平可复核）。
 */

/** 单个轮次的默认配置 */
function lottery_round_default() {
    return [
        'id'          => 0,      // 轮次 id（0 = 尚未落盘）
        'enabled'     => false,
        'title'       => '赛后抽奖',
        'note'        => '',
        'baseTickets' => 1,      // 每位参赛选手的基础抽签号
        'maxTickets'  => 0,      // 单人抽签号上限（0 = 不限制）；只约束「基础 + 战绩」，额外号不受限
        'noRepeat'    => true,   // 同一人只能中一个奖
        'showTickets' => true,   // 是否在选手端公开每位选手的抽签号
        'bonus'       => ['champion' => 2, 'runner' => 2, 'top4' => 1, 'top8' => 1, 'top16' => 1],
        'prizes'      => [],     // [{id, name, count}]
        'manual'      => [],     // uid(int) => 手动号数
        'seq'         => 0,
        'draws'       => [],     // [{id, prizeId, prizeName, count, seed, poolSize, pool, excluded, at, winners}]
        /* ---- 号码分配与开奖时间 ---- */
        'drawAt'      => '',         // 开奖时间（如 "2026-09-25 21:00"）：到点前可领号，到点后锁定并提示开奖
        'claimMode'   => 'auto',     // auto = 系统按规则分配号码 / claim = 选手自己领号
        'claimPick'   => 'both',     // claim 模式下：random 随机抽号 / manual 手动填号 / both 都可以
        'numberMax'   => 9999,       // 号码上限（claim 模式随机取号范围 1..numberMax）
        'autoFill'    => true,       // 开奖前给还没领号的选手自动补号（避免漏号失去机会）
        'claims'      => [],         // uid => ['numbers' => [..], 'at' => '领取时间']
        /* ---- 额外抽签号（名单型，全部后台可配） ---- */
        'extra'            => [],    // uid => {n: 额外号数, label: '狙击'}：指定选手额外加号
        'crownBonus'       => 0,     // 佩戴皇冠（本场赛事配置的 crowns）额外加号
        'streamTableBonus' => 1,     // 每参加 1 次直播桌（对手确认 + 主办方审核通过）额外加号
        'streamTableSide'  => 'both',// 直播桌加号对象：both = 双方都加 / host = 只给登记人
    ];
}

/** 兼容旧调用名 */
function lottery_default_cfg() { return lottery_round_default(); }

/** 归一轮次配置（补默认值 + 类型收敛）；$id 为所在轮次 id，传 null 则沿用配置里的 id */
function lottery_norm_round($d, $id = null) {
    $def = lottery_round_default();
    if (!is_array($d)) $d = [];
    foreach ($def as $k => $v) { if (!isset($d[$k])) $d[$k] = $v; }
    if (!is_array($d['bonus']))   $d['bonus']   = $def['bonus'];
    if (!is_array($d['prizes']))  $d['prizes']  = [];
    if (!is_array($d['manual']))  $d['manual']  = [];
    if (!is_array($d['draws']))   $d['draws']   = [];
    if (!is_array($d['claims']))  $d['claims']  = [];
    /* 额外抽签号名单：统一成 uid => {n, label}（兼容 uid => n 的简写） */
    if (!is_array($d['extra'])) $d['extra'] = [];
    $ex = [];
    foreach ($d['extra'] as $k => $v) {
        $uid = (int)$k;
        if ($uid <= 0) continue;
        $n = is_array($v) ? (int)($v['n'] ?? 0) : (int)$v;
        $n = max(0, min(50, $n));
        if ($n <= 0) continue;
        $ex[$uid] = ['n' => $n, 'label' => is_array($v) ? (string)($v['label'] ?? '') : ''];
    }
    $d['extra'] = $ex;
    $d['enabled']     = !empty($d['enabled']);
    $d['noRepeat']    = !empty($d['noRepeat']);
    $d['showTickets'] = !empty($d['showTickets']);
    $d['autoFill']    = !array_key_exists('autoFill', $d) || !empty($d['autoFill']);
    $d['baseTickets'] = max(0, min(50, (int)$d['baseTickets']));
    $d['maxTickets']  = max(0, min(50, (int)$d['maxTickets']));   // 0 = 不限制
    $d['crownBonus']       = max(0, min(50, (int)$d['crownBonus']));
    $d['streamTableBonus'] = max(0, min(50, (int)$d['streamTableBonus']));
    if (!in_array($d['streamTableSide'] ?? 'both', ['both', 'host'], true)) $d['streamTableSide'] = 'both';
    $d['numberMax']   = max(10, min(999999, (int)$d['numberMax']));
    $d['seq']         = max(0, (int)$d['seq']);
    $d['title']       = (string)$d['title'];
    $d['note']        = (string)$d['note'];
    $d['drawAt']      = trim((string)$d['drawAt']);
    $d['claimMode']   = ($d['claimMode'] === 'claim') ? 'claim' : 'auto';
    if (!in_array($d['claimPick'], ['random', 'manual', 'both'], true)) $d['claimPick'] = 'both';
    $d['id'] = ($id === null) ? max(0, (int)$d['id']) : (int)$id;
    return $d;
}

/** 旧版「单轮」配置形态判断（顶层直接放轮次字段） */
function lottery_is_legacy($d) {
    if (!is_array($d)) return false;
    foreach (['title', 'prizes', 'claims', 'enabled', 'draws', 'claimMode', 'baseTickets'] as $k) {
        if (array_key_exists($k, $d)) return true;
    }
    return false;
}

/** 轮次在数据数组中的下标（找不到返回 -1） */
function lottery_round_index($fd, $id) {
    $id = (int)$id;
    foreach ((array)$fd['rounds'] as $i => $r) { if ((int)$r['id'] === $id) return $i; }
    return -1;
}

/**
 * 读取抽奖数据文件并归一到「多轮次」结构：
 *   { seq: 轮次 id 自增, activeId: 当前轮次 id, rounds: [ {轮次配置}, ... ] }
 * 旧版单轮文件自动迁移为第 1 轮；文件不存在时在内存里给出一个默认首轮（保存时落盘）。
 */
function lottery_read_file() {
    $raw = json_read($GLOBALS['lotteryFile'], null);
    $fd  = ['seq' => 0, 'activeId' => 0, 'rounds' => []];
    if (is_array($raw) && isset($raw['rounds']) && is_array($raw['rounds'])) {
        $used = [];
        foreach ($raw['rounds'] as $r) {
            if (!is_array($r)) continue;
            $r = lottery_norm_round($r);
            if ($r['id'] <= 0 || isset($used[$r['id']])) { $fd['seq']++; $r['id'] = $fd['seq']; }
            else { $r['id'] = (int)$r['id']; }
            $used[$r['id']] = true;
            if ($r['id'] > $fd['seq']) $fd['seq'] = $r['id'];
            $fd['rounds'][] = $r;
        }
        $fd['seq']      = max($fd['seq'], (int)($raw['seq'] ?? 0));
        $fd['activeId'] = (int)($raw['activeId'] ?? 0);
    } elseif (lottery_is_legacy($raw)) {
        $fd['rounds']   = [lottery_norm_round($raw, 1)];
        $fd['seq']      = 1;
        $fd['activeId'] = 1;
    }
    if (!$fd['rounds']) {                       // 尚无任何轮次：内存中给默认首轮，保存时落盘
        $r = lottery_round_default();
        $fd['seq'] = max(1, $fd['seq']);
        $r['id'] = $fd['seq'];
        $fd['rounds']   = [$r];
        $fd['activeId'] = $r['id'];
    }
    if (lottery_round_index($fd, $fd['activeId']) < 0) $fd['activeId'] = (int)$fd['rounds'][0]['id'];
    return $fd;
}

/** 写回抽奖数据文件（多轮次结构） */
function lottery_write_file($fd) {
    $dir = dirname($GLOBALS['lotteryFile']);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    return json_write($GLOBALS['lotteryFile'], $fd);
}

/** 轮次概览列表（管理端切换用；也是选手端历史轮次的来源） */
function lottery_rounds_brief($fd = null) {
    if ($fd === null) $fd = lottery_read_file();
    $out = [];
    foreach ($fd['rounds'] as $r) {
        $drawn = [];
        foreach ($r['draws'] as $d) $drawn[(int)$d['prizeId']] = true;
        $total = 0; $done = 0;
        foreach ($r['prizes'] as $p) { $total++; if (isset($drawn[(int)$p['id']])) $done++; }
        $out[] = [
            'id'      => (int)$r['id'],
            'title'   => (string)$r['title'],
            'note'    => (string)$r['note'],
            'enabled' => !empty($r['enabled']),
            'active'  => ((int)$r['id'] === (int)$fd['activeId']),
            'drawAt'  => (string)$r['drawAt'],
            'claims'  => count((array)$r['claims']),
            'prizes'  => $total,
            'drawn'   => $done,
            'anyDraw' => !empty($r['draws']),
        ];
    }
    return $out;
}

/** 战绩激励档位（按战绩排行名次，取命中的最高一档） */
function lottery_tiers() {
    return [
        ['key' => 'champion', 'label' => '冠军',   'rank' => 1],
        ['key' => 'runner',   'label' => '亚军',   'rank' => 2],
        ['key' => 'top4',     'label' => '四强',   'rank' => 4],
        ['key' => 'top8',     'label' => '八强',   'rank' => 8],
        ['key' => 'top16',    'label' => '十六强', 'rank' => 16],
    ];
}

/**
 * 读取某一轮次的配置。
 * $roundId <= 0 时取「当前轮次」（activeId），并记录到 $GLOBALS['lotteryActiveId']。
 */
function load_lottery($roundId = 0) {
    $fd = lottery_read_file();
    $id = (int)$roundId;
    if ($id <= 0) $id = (int)$fd['activeId'];
    $i = lottery_round_index($fd, $id);
    if ($i < 0) $i = 0;
    $GLOBALS['lotteryActiveId'] = (int)$fd['rounds'][$i]['id'];
    return $fd['rounds'][$i];
}

/** 保存某一轮次配置（按 $d['id'] 定位，缺省写回当前轮次）；找不到则追加为新轮次 */
function save_lottery($d) {
    $fd = lottery_read_file();
    $id = (int)($d['id'] ?? 0);
    if ($id <= 0) $id = (int)($GLOBALS['lotteryActiveId'] ?? 0);
    $d  = lottery_norm_round($d, $id);
    $i  = lottery_round_index($fd, $id);
    if ($i >= 0) {
        $fd['rounds'][$i] = $d;
    } else {
        if ($id <= 0) { $fd['seq'] = (int)$fd['seq'] + 1; $id = $fd['seq']; $d['id'] = $id; }
        if ($id > (int)$fd['seq']) $fd['seq'] = $id;
        $fd['rounds'][] = $d;
    }
    $GLOBALS['lotteryActiveId'] = $id;
    return lottery_write_file($fd);
}

/** 手动号数：兼容 int / 字符串两种键 */
function lottery_manual_of($cfg, $uid) {
    $m = $cfg['manual'];
    $uid = (int)$uid;
    if (isset($m[$uid])) return (int)$m[$uid];
    if (isset($m[(string)$uid])) return (int)$m[(string)$uid];
    return null;
}

/* ---------- 额外号来源（皇冠 / 名单型额外 / 直播桌） ---------- */

/** 本场赛事的皇冠名单（每场赛事单独配置），返回 uid => true */
function ev_crowns($ev) {
    $out = [];
    foreach ((array)($ev['crowns'] ?? []) as $k => $v) {
        $uid = is_array($v) ? (int)($v['uid'] ?? 0) : (int)(is_string($k) ? $k : $v);
        if ($uid > 0) $out[$uid] = true;
    }
    return $out;
}

/** 该选手在本场赛事是否佩戴皇冠 */
function lottery_is_crown($ev, $uid) {
    $c = ev_crowns($ev);
    return isset($c[(int)$uid]);
}

/** 名单型额外号：返回 ['n' => 号数, 'label' => '狙击'] */
function lottery_extra_of($cfg, $uid) {
    $e = (array)($cfg['extra'] ?? []);
    $uid = (int)$uid;
    $v = isset($e[$uid]) ? $e[$uid] : (isset($e[(string)$uid]) ? $e[(string)$uid] : null);
    if ($v === null) return ['n' => 0, 'label' => ''];
    if (is_array($v)) return ['n' => (int)($v['n'] ?? 0), 'label' => (string)($v['label'] ?? '')];
    return ['n' => (int)$v, 'label' => ''];
}

/**
 * 直播桌有效次数：只统计状态为 approved（对手已确认 + 主办方审核通过）的登记。
 * $bothSide = true 时，登记人与对手各算 1 次；false 时只算登记人。
 */
function lottery_stream_count($uid, $bothSide = true) {
    $f = isset($GLOBALS['tablesFile']) ? (string)$GLOBALS['tablesFile'] : '';
    if ($f === '' || !is_file($f)) return 0;
    $d = json_read($f, []);
    $uid = (int)$uid;
    $n = 0;
    foreach ((array)($d['list'] ?? []) as $t) {
        if (($t['status'] ?? '') !== 'approved') continue;
        if ((int)($t['uid'] ?? 0) === $uid) { $n++; continue; }
        if ($bothSide && (int)($t['oppUid'] ?? 0) === $uid) $n++;
    }
    return $n;
}

/**
 * 计算每位选手的抽签号。
 * 号数 = 基础 + 战绩档位 + 名单型额外(+n) + 皇冠(+n) + 直播桌(次数 × 每次加号)，
 * 上限 maxTickets 只约束「基础 + 战绩」部分，额外号一律不截断；manual 手动值覆盖全部。
 * 返回按「号数多 → 名次靠前 → uid」排序的数组，每项含名次 / 战绩 / 号数构成说明。
 */
function lottery_tickets($ev, $players, $m, $cfg) {
    $users = load_users();
    $umap  = users_map($users);
    $sum   = build_event_summary($ev, $players, $m);
    $standings = isset($sum['standings']) ? $sum['standings'] : [];

    $rankByUid = []; $statByUid = [];
    foreach ($standings as $r) {
        $rankByUid[(int)$r['uid']] = (int)$r['rank'];
        $statByUid[(int)$r['uid']] = $r;
    }

    $base = max(0, (int)$cfg['baseTickets']);
    $cap  = max(0, (int)$cfg['maxTickets']);                 // 0 = 不限制
    $crownBonus  = max(0, (int)($cfg['crownBonus'] ?? 0));
    $streamBonus = max(0, (int)($cfg['streamTableBonus'] ?? 0));
    $bothSide    = (($cfg['streamTableSide'] ?? 'both') !== 'host');   // 直播桌双方是否都加号
    $crowns      = ev_crowns($ev);
    $tiers = lottery_tiers();
    $list = [];

    foreach ($players['list'] as $p) {
        if (($p['status'] ?? '') !== 'approved') continue;      // 只统计已通过报名的参赛选手
        $uid = (int)$p['uid'];
        $u   = isset($umap[$uid]) ? $umap[$uid] : null;
        $st  = isset($statByUid[$uid]) ? $statByUid[$uid] : null;
        $rank = isset($rankByUid[$uid]) ? $rankByUid[$uid] : 0;

        $bonus = 0; $tierLabel = '';
        if ($rank > 0) {
            foreach ($tiers as $t) {
                if ($rank <= $t['rank']) {
                    $v = isset($cfg['bonus'][$t['key']]) ? (int)$cfg['bonus'][$t['key']] : 0;
                    if ($v > 0) { $bonus = $v; $tierLabel = $t['label']; }
                    break;                                       // 只取命中的最高一档
                }
            }
        }

        /* ---- 额外号来源（全部后台可配） ---- */
        $ex      = lottery_extra_of($cfg, $uid);          // 名单型：狙击 +1 等
        $exN     = (int)$ex['n'];
        $exLabel = (string)$ex['label'];
        $isCrown = isset($crowns[$uid]);                  // 皇冠（本场赛事单独配置）
        $crownN  = $isCrown ? $crownBonus : 0;
        $stCnt   = lottery_stream_count($uid, $bothSide); // 直播桌有效次数
        $stN     = $streamBonus * $stCnt;

        /* 上限只约束「基础 + 战绩」；额外号一律不截断（0 = 不限制） */
        $core = $base + $bonus;
        if ($cap > 0 && $core > $cap) $core = $cap;
        $extraSum = $exN + $crownN + $stN;
        $auto  = $core + $extraSum;
        $manual = lottery_manual_of($cfg, $uid);
        $total  = ($manual === null) ? $auto : max(0, min(50, $manual));

        /* 号数构成说明（前端展示「为什么我是 3 号」） */
        $parts = [];
        if ($base > 0) $parts[] = '基础 ' . $base;
        if ($bonus > 0) $parts[] = ($tierLabel !== '' ? $tierLabel : '战绩') . ' +' . $bonus;
        if ($cap > 0 && ($base + $bonus) > $cap) $parts[] = '上限截断至 ' . $cap;
        if ($exN > 0)  $parts[] = ($exLabel !== '' ? $exLabel : '特殊') . ' +' . $exN;
        if ($crownN > 0) $parts[] = '皇冠 +' . $crownN;
        if ($stN > 0)  $parts[] = '直播桌 ' . $stCnt . ' 次 +' . $stN;
        if ($manual !== null) $parts = ['手动指定 ' . $total];

        $list[] = [
            'uid'       => $uid,
            'nick'      => $u ? display_name($u) : ('选手#' . $uid),
            'name'      => $u ? $u['u'] : '',
            'battletag' => (string)($p['battletag'] ?? ''),
            'rank'      => $rank,
            'w'         => $st ? (int)$st['w'] : 0,
            'l'         => $st ? (int)$st['l'] : 0,
            'record'    => $st ? ($st['w'] . '胜' . $st['l'] . '负') : '未出战',
            'tier'      => $tierLabel,
            'base'      => $base,
            'bonus'     => $bonus,
            'extra'     => $exN,
            'extraLabel'=> $exLabel,
            'crown'     => $isCrown,
            'streamCnt' => $stCnt,
            'streamAdd' => $stN,
            'core'      => $core,
            'auto'      => $auto,
            'manual'    => $manual,
            'tickets'   => $total,
            'breakdown' => implode(' · ', $parts),
        ];
    }

    usort($list, function ($x, $y) {
        if ($x['tickets'] !== $y['tickets']) return $y['tickets'] - $x['tickets'];
        $rx = $x['rank'] ? $x['rank'] : 99999;
        $ry = $y['rank'] ? $y['rank'] : 99999;
        if ($rx !== $ry) return $rx - $ry;
        return $x['uid'] - $y['uid'];
    });
    return $list;
}

/**
 * 某场赛事的抽奖摘要（供「赛事中心 / 首页」宣传条使用）。
 * 该处没有赛事上下文（$GLOBALS['lotteryFile'] 未指向本场），因此直接按目录读。
 * 多轮次取「当前轮次」；旧版单轮文件同样兼容。
 */
function lottery_summary_at($dir) {
    $f = $dir . '/lottery.json';
    if (!is_file($f)) return null;
    $d = json_decode((string)@file_get_contents($f), true);
    if (!is_array($d)) return null;

    $r = null; $roundCount = 1;
    if (isset($d['rounds']) && is_array($d['rounds']) && $d['rounds']) {
        $fd = ['seq' => (int)($d['seq'] ?? 0), 'activeId' => (int)($d['activeId'] ?? 0), 'rounds' => $d['rounds']];
        $i = lottery_round_index($fd, $fd['activeId']);
        if ($i < 0) $i = count($fd['rounds']) - 1;
        $r = lottery_norm_round($fd['rounds'][$i]);
        $roundCount = count($fd['rounds']);
    } elseif (lottery_is_legacy($d)) {
        $r = lottery_norm_round($d);
    }
    if (!$r || empty($r['enabled'])) return null;

    return [
        'title'     => (string)$r['title'] ?: '抽奖',
        'drawAt'    => (string)$r['drawAt'],
        'claimMode' => ($r['claimMode'] === 'claim') ? 'claim' : 'auto',
        'drawn'     => !empty($r['draws']),
        'prizes'    => count($r['prizes']),
        'rounds'    => $roundCount,
    ];
}

/** 从请求中取轮次 id（GET 的 round_id / POST body 的 round_id），未指定返回 0（= 当前轮次） */
function lottery_req_round_id($body = null) {
    $id = isset($_REQUEST['round_id']) ? (int)$_REQUEST['round_id'] : 0;
    if ($id <= 0 && is_array($body) && isset($body['round_id'])) $id = (int)$body['round_id'];
    return max(0, $id);
}

/**
 * 选手端要展示的「当前轮次」：优先取当前轮（activeId），
 * 若当前轮未开启则回退到最近一个已开启的轮次；都没有则返回 null。
 */
function lottery_player_round($fd) {
    $i = lottery_round_index($fd, $fd['activeId']);
    if ($i >= 0 && !empty($fd['rounds'][$i]['enabled'])) return $fd['rounds'][$i];
    for ($k = count($fd['rounds']) - 1; $k >= 0; $k--) {
        if (!empty($fd['rounds'][$k]['enabled'])) return $fd['rounds'][$k];
    }
    return null;
}

/* ---------- 号码分配与领取 ---------- */

/** 取某位选手在 claim 模式下已领取的号码（升序去重） */
function lottery_numbers_of($cfg, $uid) {
    $c = null;
    if (isset($cfg['claims'][$uid])) $c = $cfg['claims'][$uid];
    elseif (isset($cfg['claims'][(string)$uid])) $c = $cfg['claims'][(string)$uid];
    if (!is_array($c)) return [];
    $out = [];
    foreach ((array)($c['numbers'] ?? []) as $n) { $n = (int)$n; if ($n > 0) $out[] = $n; }
    $out = array_values(array_unique($out));
    sort($out);
    return $out;
}

/** 已被领取的号码集合：号码 => true */
function lottery_used_numbers($cfg) {
    $used = [];
    foreach ((array)$cfg['claims'] as $c) {
        foreach ((array)($c['numbers'] ?? []) as $n) { $n = (int)$n; if ($n > 0) $used[$n] = true; }
    }
    return $used;
}

/**
 * 把「抽签号数量」实体化为「具体号码」。
 *   auto  模式：号码 = 1..N 连续，按 (号数 → 名次 → uid) 顺序分配，顺序固定 → 可复算；
 *   claim 模式：读取选手已领取的号码。
 * 返回：owner[号码=>uid]、byUid[uid=>[号码…]]、pool[号码…]（顺序固定）
 */
function lottery_number_pool($tickets, $cfg) {
    $owner = []; $byUid = []; $pool = [];
    if (($cfg['claimMode'] ?? 'auto') === 'claim') {
        foreach ($tickets as $t) {
            $uid = (int)$t['uid'];
            $nums = lottery_numbers_of($cfg, $uid);
            if (!$nums) continue;
            $byUid[$uid] = $nums;
            foreach ($nums as $n) { $owner[$n] = $uid; $pool[] = $n; }
        }
        sort($pool);
    } else {
        $i = 0;
        foreach ($tickets as $t) {
            $uid = (int)$t['uid'];
            $c = (int)$t['tickets'];
            if ($c <= 0) continue;
            for ($k = 0; $k < $c; $k++) {
                $i++;
                $byUid[$uid][] = $i;
                $owner[$i] = $uid;
                $pool[] = $i;
            }
        }
    }
    return ['owner' => $owner, 'byUid' => $byUid, 'pool' => $pool];
}

/** 在 1..max 中随机取一个未被占用的号码（claim 模式） */
function lottery_pick_free_number($used, $max) {
    $left = $max - count($used);
    if ($left <= 0) return 0;
    $k = mt_rand(1, $left);
    for ($n = 1; $n <= $max; $n++) {
        if (isset($used[$n])) continue;
        $k--;
        if ($k <= 0) return $n;
    }
    return 0;
}

/**
 * 从号码池抽 n 位中奖者（不放回：中奖者的全部号码一并移出，同一奖项内不重复中奖）。
 * $pool 为号码列表（顺序固定），返回 [['uid'=>..,'number'=>..], ...]
 */
function lottery_pick_by_number($owner, $pool, $n) {
    $pool = array_values($pool);
    $winners = [];
    while ($n > 0 && $pool) {
        $idx = mt_rand(0, count($pool) - 1);
        $num = (int)$pool[$idx];
        $uid = isset($owner[$num]) ? (int)$owner[$num] : 0;
        if ($uid > 0) {
            $winners[] = ['uid' => $uid, 'number' => $num];
            $pool = array_values(array_filter($pool, function ($x) use ($owner, $uid) {
                $x = (int)$x;
                return !isset($owner[$x]) || (int)$owner[$x] !== $uid;
            }));
        } else {
            $pool = array_values(array_filter($pool, function ($x) use ($num) { return (int)$x !== $num; }));
        }
        $n--;
    }
    return $winners;
}

/** 开奖时间戳（未设置返回 0） */
function lottery_draw_at_ts($cfg) {
    $s = trim((string)$cfg['drawAt']);
    if ($s === '') return 0;
    $ts = @strtotime($s);
    return $ts ? (int)$ts : 0;
}

/** 抽签号是否已锁定（已开过奖、或已到开奖时间 → 不能再领号） */
function lottery_locked($cfg) {
    if (!empty($cfg['draws'])) return true;
    $ts = lottery_draw_at_ts($cfg);
    return $ts > 0 && time() >= $ts;
}

/**
 * claim 模式下开奖前补号：给「还没领满应有号数」的选手自动补号（autoFill 开启时）。
 * 直接修改 $cfg['claims']，返回补号数量。
 */
function lottery_autofill_claims(&$cfg, $tickets) {
    if (($cfg['claimMode'] ?? 'auto') !== 'claim') return 0;
    $max  = max(10, min(999999, (int)$cfg['numberMax']));
    $used = lottery_used_numbers($cfg);
    $filled = 0;
    foreach ($tickets as $t) {
        $uid = (int)$t['uid'];
        $want = (int)$t['tickets'];
        if ($want <= 0) continue;
        $have = count(lottery_numbers_of($cfg, $uid));
        while ($have < $want) {
            $n = lottery_pick_free_number($used, $max);
            if ($n <= 0) break;
            $used[$n] = true;
            $cfg['claims'][$uid]['numbers'][] = $n;
            if (!isset($cfg['claims'][$uid]['at'])) $cfg['claims'][$uid]['at'] = now_str();
            $cfg['claims'][$uid]['auto'] = true;
            $have++; $filled++;
        }
    }
    return $filled;
}

/** 开奖记录 → 展示用（附票数与校验信息） */
function lottery_draw_view($d, $tmap = null) {
    $winners = [];
    foreach ((array)($d['winners'] ?? []) as $w) {
        $uid = (int)$w['uid'];
        $winners[] = [
            'uid'       => $uid,
            'nick'      => (string)($w['nick'] ?? ('选手#' . $uid)),
            'battletag' => (string)($w['battletag'] ?? ''),
            'tickets'   => (int)($w['tickets'] ?? 0),
            'number'    => (int)($w['number'] ?? 0),
        ];
    }
    return [
        'id'         => (int)($d['id'] ?? 0),
        'prizeId'    => (int)($d['prizeId'] ?? 0),
        'prizeName'  => (string)($d['prizeName'] ?? ''),
        'count'      => (int)($d['count'] ?? 0),
        'seed'       => (int)($d['seed'] ?? 0),
        'poolSize'   => (int)($d['poolSize'] ?? 0),
        'pool'       => array_map('intval', (array)($d['pool'] ?? [])),
        'owners'     => (array)($d['owners'] ?? []),
        'excluded'   => array_map('intval', (array)($d['excluded'] ?? [])),
        'at'         => (string)($d['at'] ?? ''),
        'winners'    => $winners,
    ];
}

/** 主办方视图：配置 + 抽签号与号码 + 奖项开奖状态 + 号码池概况（含皇冠 / 额外号配置） */
function lottery_admin_view($cfg, $tickets, $ev = null) {
    if ($ev === null) $ev = load_event();
    $byPrize = [];
    foreach ($cfg['draws'] as $d) $byPrize[(int)$d['prizeId']] = $d;

    $prizes = [];
    foreach ($cfg['prizes'] as $p) {
        $pid = (int)$p['id'];
        $d = isset($byPrize[$pid]) ? $byPrize[$pid] : null;
        $prizes[] = [
            'id'    => $pid,
            'name'  => (string)$p['name'],
            'count' => max(1, (int)$p['count']),
            'drawn' => $d ? lottery_draw_view($d) : null,
        ];
    }

    $np = lottery_number_pool($tickets, $cfg);
    $claimed = 0;
    foreach ($tickets as $i => $t) {
        $uid = (int)$t['uid'];
        $nums = isset($np['byUid'][$uid]) ? $np['byUid'][$uid] : [];
        if ($nums) $claimed++;
        $tickets[$i]['numbers'] = $nums;
    }

    return [
        'id'          => (int)($cfg['id'] ?? 0),
        'rounds'      => lottery_rounds_brief(),
        'enabled'     => !empty($cfg['enabled']),
        'title'       => (string)$cfg['title'],
        'note'        => (string)$cfg['note'],
        'baseTickets' => (int)$cfg['baseTickets'],
        'maxTickets'  => (int)$cfg['maxTickets'],
        'noRepeat'    => !empty($cfg['noRepeat']),
        'showTickets' => !empty($cfg['showTickets']),
        'bonus'       => $cfg['bonus'],
        'tiers'       => lottery_tiers(),
        /* 额外号配置（全部后台可配） */
        'crowns'           => array_keys(ev_crowns($ev)),
        'extra'            => $cfg['extra'],
        'crownBonus'       => (int)$cfg['crownBonus'],
        'streamTableBonus' => (int)$cfg['streamTableBonus'],
        'streamTableSide'  => (string)$cfg['streamTableSide'],
        'prizes'      => $prizes,
        'tickets'     => $tickets,
        'drawAt'      => (string)$cfg['drawAt'],
        'drawAtTs'    => lottery_draw_at_ts($cfg),
        'claimMode'   => (string)$cfg['claimMode'],
        'claimPick'   => (string)$cfg['claimPick'],
        'numberMax'   => (int)$cfg['numberMax'],
        'autoFill'    => !empty($cfg['autoFill']),
        'locked'      => lottery_locked($cfg),
        'poolSize'    => count($np['pool']),
        'totalTickets'=> count($np['pool']),
        'players'     => count($tickets),
        'eligible'    => count($tickets),
        'claimed'     => $claimed,
    ];
}

/** 赞助流水中「资金」类已确认合计 */
function sponsor_money_sum($cfg) {
    $sum = 0.0;
    foreach ($cfg['list'] as $f) {
        if (($f['type'] ?? 'money') === 'item') continue;
        if (($f['status'] ?? '') !== 'confirmed') continue;
        $sum += (float)($f['amount'] ?? 0);
    }
    return $sum;
}

/** 赏金结算核心：返回 wallet（uid => 当前赏金）、quit / eliminated 集合 */
function bounty_calc($ev, $players, $m) {
    $b = load_bounty($ev);
    $mains = [];
    $quit = [];
    foreach ($players['list'] as $r) {
        if (($r['status'] ?? '') !== 'approved') continue;
        $slot = slot_of($r);
        if ($slot === 'main') $mains[(int)$r['uid']] = true;
        elseif ($slot === 'out') $quit[(int)$r['uid']] = true;
    }
    $entryCount = count($mains) + count($quit);
    $cfg = load_sponsor();
    $sponsorSum = sponsor_money_sum($cfg);

    $entryBounty = round($b['perEntry'] * $entryCount, 2);
    $base = round($entryBounty + $b['extra'] + $sponsorSum, 2);
    if ($b['likeAsPool']) {
        $likeTop = round(max(0, $b['likeCount'] - $base), 2);
        $pool = max($b['likeCount'], $base);
    } else {
        $likeTop = 0;
        $pool = $base;
    }
    $initB = $b['initBounty'] > 0 ? $b['initBounty'] : ($entryCount > 0 ? round($pool / $entryCount, 2) : 0);

    $wallet = [];
    foreach ($mains as $uid => $_) $wallet[$uid] = $initB;
    foreach ($quit as $uid => $_) $wallet[$uid] = $initB;
    $eliminated = [];

    if ($b['enabled'] && $entryCount > 0) {
        foreach ($m['list'] as $x) {
            if (($x['status'] ?? '') !== 'confirmed') continue;
            $pa = (int)($x['playerA'] ?? 0);
            $pb = (int)($x['playerB'] ?? 0);
            if ($pa <= 0 || $pb <= 0) continue;
            $winner = (int)($x['winner'] ?? 0);
            if ($winner !== $pa && $winner !== $pb) continue;
            $loser = ($winner === $pa) ? $pb : $pa;
            $lw = $wallet[$loser] ?? 0;
            if (isset($quit[$loser])) {
                // 弃赛离场：保留 quitKeepPct%，其余归对手
                $keep = round($lw * $b['quitKeepPct'] / 100, 2);
            } elseif ($b['mode'] === 'fixed') {
                $wallet[$winner] = ($wallet[$winner] ?? 0) + $b['perWin'];
                $wallet[$loser] = $lw;
                $eliminated[$loser] = true;
                continue;
            } else {
                $keep = round($lw * $b['loserKeepPct'] / 100, 2);
                if ($keep < $b['minPayout']) $keep = 0;   // 不足起提金额：保底归零，全额归胜者
            }
            $take = round($lw - $keep, 2);
            $wallet[$winner] = round(($wallet[$winner] ?? 0) + $take, 2);
            $wallet[$loser] = $keep;
            $eliminated[$loser] = true;
        }
    }
    return ['b' => $b, 'wallet' => $wallet, 'quit' => $quit, 'eliminated' => $eliminated,
            'entryCount' => $entryCount, 'entryBounty' => $entryBounty, 'sponsorSum' => $sponsorSum,
            'likeTop' => $likeTop, 'pool' => $pool];
}

/** 奖池视图（选手端 state / 后台 admin_state 共用：配置 + 计算值 + 赏金榜 + 提现名单） */
function bounty_view($ev, $players, $m, $umap) {
    $c = bounty_calc($ev, $players, $m);
    $b = $c['b'];
    $out = $b;
    $out['pool'] = money_fmt($c['pool']);
    $out['entryBounty'] = money_fmt($c['entryBounty']);
    $out['entryCount'] = $c['entryCount'];
    $out['sponsor'] = money_fmt($c['sponsorSum']);
    $out['likeTop'] = money_fmt($c['likeTop']);

    $board = [];
    $payoutList = [];
    $payoutTotal = 0.0;
    foreach ($c['wallet'] as $uid => $amt) {
        $u = isset($umap[(int)$uid]) ? $umap[(int)$uid] : null;
        $row = [
            'uid' => (int)$uid,
            'nick' => $u ? display_name($u) : '选手#' . $uid,
            'bounty' => money_fmt($amt),
            'quit' => isset($c['quit'][$uid]),
            'eliminated' => isset($c['eliminated'][$uid]) && !isset($c['quit'][$uid]),
            'payout' => 0,
        ];
        if ($row['eliminated'] && $amt >= $b['minPayout']) {
            $row['payout'] = money_fmt($amt);
            $payoutList[] = ['uid' => (int)$uid, 'nick' => $row['nick'], 'amount' => $row['payout']];
            $payoutTotal += (float)$row['payout'];
        }
        $board[] = $row;
    }
    usort($board, function ($a, $b2) { return (float)$b2['bounty'] <=> (float)$a['bounty']; });
    $out['board'] = $board;
    $out['payouts'] = $payoutList;
    $out['payoutTotal'] = money_fmt($payoutTotal);
    return $out;
}

/** 当前用户提现视图 */
function payout_view($ev, $players, $m, $umap) {
    $uid = logged_uid();
    $out = ['open' => false, 'login' => (bool)$uid, 'eligible' => false, 'amount' => 0, 'minPayout' => 0, 'request' => null];
    $b = load_bounty($ev);
    if (!$b['enabled']) return $out;
    $out['open'] = true;
    $out['minPayout'] = money_fmt($b['minPayout']);
    if (!$uid) return $out;

    $po = load_payouts();
    foreach ($po['list'] as $f) {
        if ((int)$f['uid'] !== (int)$uid) continue;
        $out['request'] = [
            'id' => (int)$f['id'],
            'amount' => $f['amount'],
            'method' => $f['method'],
            'methodLabel' => method_label($f['method']),
            'account' => $f['account'] ?? '',
            'note' => $f['note'] ?? '',
            'img' => $f['img'] ?? '',
            'status' => $f['status'],
            'time' => $f['time'],
        ];
        return $out;
    }
    // 未登记：判断是否可提现
    $c = bounty_calc($ev, $players, $m);
    if (isset($c['wallet'][$uid]) && isset($c['eliminated'][$uid]) && !isset($c['quit'][$uid])) {
        $amt = $c['wallet'][$uid];
        if ($amt >= $b['minPayout']) {
            $out['eligible'] = true;
            $out['amount'] = money_fmt($amt);
        }
    }
    return $out;
}

/** 后台提现登记列表 */
function payout_requests_view($umap) {
    $po = load_payouts();
    $out = [];
    foreach ($po['list'] as $f) {
        $u = isset($umap[(int)$f['uid']]) ? $umap[(int)$f['uid']] : null;
        $out[] = [
            'id' => (int)$f['id'],
            'uid' => (int)$f['uid'],
            'nick' => $u ? display_name($u) : '选手#' . $f['uid'],
            'amount' => $f['amount'],
            'method' => $f['method'],
            'methodLabel' => method_label($f['method']),
            'account' => $f['account'] ?? '',
            'note' => $f['note'] ?? '',
            'img' => $f['img'] ?? '',
            'status' => $f['status'],
            'time' => $f['time'],
        ];
    }
    return $out;
}

/** 保存 base64 图片到指定目录，返回文件名（失败返回 null） */
function save_data_img($data, $dir, $prefix) {
    $img = decode_shot($data);
    if ($img === null) return null;
    if (!is_dir($dir)) @mkdir($dir, 0775, true);      // 新赛事可能还没有 uploads/ 目录
    $fn = $prefix . date('YmdHis') . '_' . substr(bin2hex(random_bytes(3)), 0, 6) . '.' . $img['ext'];
    if (!@file_put_contents($dir . '/' . $fn, $img['bin'])) return null;
    return $fn;
}

/** 抓取 B 站视频点赞数（成功返回 int，失败返回 null） */
function bili_fetch_like($likeUrl) {
    if (!preg_match('/(BV[0-9A-Za-z]{8,12})/', (string)$likeUrl, $mm)) return null;
    $ch = curl_init('https://api.bilibili.com/x/web-interface/view?bvid=' . urlencode($mm[1]));
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 6,
        CURLOPT_CONNECTTIMEOUT => 4,
        CURLOPT_SSL_VERIFYPEER => false,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (hs-tournament/1.0)',
    ]);
    $body = curl_exec($ch);
    curl_close($ch);
    if (!is_string($body) || $body === '') return null;
    $j = json_decode($body, true);
    $like = isset($j['data']['stat']['like']) ? (int)$j['data']['stat']['like'] : -1;
    return $like >= 0 ? $like : null;
}

/** 访问赛事页时自动同步 B 站点赞（距上次抓取超过 15 分钟才抓，失败静默回退） */
function maybe_sync_like($ev) {
    $b = load_bounty($ev);
    if (!$b['enabled'] || !$b['likeAuto'] || $b['likeUrl'] === '') return;
    $last = $b['likeFetchedAt'] !== '' ? strtotime($b['likeFetchedAt']) : false;
    if ($last !== false && (time() - $last) < 900) return;
    $like = bili_fetch_like($b['likeUrl']);
    if ($like === null) return;
    $ev['bounty']['likeCount'] = $like;
    $ev['bounty']['likeFetchedAt'] = now_str();
    save_event($ev);
}

function first_to($ev) { return (int)ceil($ev['bestOf'] / 2); }

/* ============ 赛制 · 职业 Ban 工具 ============ */

/** 炉石传说 11 个职业（顺序稳定，对应索引 1-11） */
function hs_classes() {
    return ['德鲁伊', '猎人', '法师', '圣骑士', '牧师', '潜行者', '萨满', '术士', '战士', '恶魔猎手', '死亡骑士'];
}
/** 职业索引 → 名称；越界返回 null */
function hs_class_name($i) {
    $c = hs_classes();
    return isset($c[$i - 1]) ? $c[$i - 1] : null;
}

/** 分轮自定义 BO 列表（空 = 全程用默认 bestOf） */
function best_ofs_list($ev) {
    return is_array($ev['bestOfs'] ?? null) ? $ev['bestOfs'] : [];
}

/** 某轮的单场赛制 BO（1/3/5/7）：优先读分轮配置表，其次旧的分轮列表，最后默认 bestOf */
function round_best_of($ev, $round) {
    $cfg = round_config($ev, $round);
    if ($cfg) {
        $bo = (int)$cfg['bo'];
        if (in_array($bo, [1, 3, 5, 7], true)) return $bo;
    }
    $list = best_ofs_list($ev);
    if ($list) {
        $bo = (int)$ev['bestOf'];
        $i = max(0, (int)$round - 1);
        $bo = isset($list[$i]) ? (int)$list[$i] : (int)end($list);
        if (in_array($bo, [1, 3, 5, 7], true)) return $bo;
    }
    return (int)$ev['bestOf'];
}

/** 某轮每方自备职业数：优先读分轮配置表，其次全局 deckCount */
function round_class_count($ev, $round) {
    $cfg = round_config($ev, $round);
    if ($cfg) return max(1, min(6, (int)$cfg['cc']));
    return max(1, min(6, (int)$ev['deckCount']));
}

/** 单场职业数：行级 cc 优先（分段赛制的双败阶段逐场标记 / 分组赛逐场标记），否则按轮次配置 */
function match_row_class_count($x, $ev) {
    $cc = (int)($x['cc'] ?? 0);
    if ($cc > 0) return max(1, min(6, $cc));
    return round_class_count($ev, match_round_no($x, $ev));
}

/** 某轮是否启用职业 Ban：优先读分轮配置表，其次旧逻辑（全局开关+起始轮） */
function round_ban_enabled($ev, $round) {
    $cfg = round_config($ev, $round);
    if ($cfg !== null) return !empty($cfg['ban']);
    return ban_enabled($ev) && (int)$round >= ban_start_round($ev);
}

/** 某轮先到几胜（first to win） */
function match_first_to($ev, $round) { return (int)ceil(round_best_of($ev, $round) / 2); }

/** 单场比赛实际 BO：优先使用行自带 bo（分组赛按 胜者组/败者组/小组赛/总决赛 逐场标记），否则按轮次配置 */
function match_row_bo($x, $ev) {
    $bo = (int)($x['bo'] ?? 0);
    if ($bo > 0) return $bo;
    return round_best_of($ev, (int)$x['round']);
}

/** 单场比赛先到几胜 */
function match_row_first_to($x, $ev) { return (int)ceil(match_row_bo($x, $ev) / 2); }

/** 轮次范围文本：第N轮 / 第N~M轮 */
function round_range_text($from, $to) {
    $from = (int)$from; $to = (int)$to;
    return $from === $to ? '第' . $from . '轮' : '第' . $from . '~' . $to . '轮';
}

/** 把逐轮分轮配置压缩为「相邻相同」段：[{from,to,mode,cc,bo,ban}]，mode 已按全局 deckRule 兜底解析 */
function round_segments($ev) {
    $rows = rounds_list($ev);
    if (!$rows) return [];
    $defMode = (string)$ev['deckRule'];
    $segs = [];
    $n = count($rows);
    for ($i = 0; $i < $n; $i++) {
        $r = $rows[$i];
        $mode = !empty($r['mode']) ? $r['mode'] : $defMode;
        $cc = max(1, min(6, (int)($r['cc'] ?? 4)));
        $bo = (int)($r['bo'] ?? 3);
        $ban = !empty($r['ban']);
        $last = $segs ? count($segs) - 1 : -1;
        if ($last >= 0 && $segs[$last]['mode'] === $mode && $segs[$last]['cc'] === $cc &&
            $segs[$last]['bo'] === $bo && $segs[$last]['ban'] === $ban) {
            $segs[$last]['to'] = $i + 1;
        } else {
            $segs[] = ['from' => $i + 1, 'to' => $i + 1, 'mode' => $mode, 'cc' => $cc, 'bo' => $bo, 'ban' => $ban];
        }
    }
    return $segs;
}

/** 分轮赛制简介（含每段模式名 / 职业数 / BO / Ban），如
 *  "第1~2轮 征服·4职业·BO3 · 第3轮 KOF·2职业·BO5（含Ban）"；无分轮配置返回 null */
function rounds_brief($ev) {
    if (($ev['format'] ?? 'single') === 'roundtable') return rt_brief($ev);
    $rows = rounds_list($ev);
    if (!$rows) return null;
    $parts = [];
    foreach (round_segments($ev) as $s) {
        $txt = round_range_text($s['from'], $s['to']) . ' ' . deck_rule_label($s['mode']);
        if ($s['mode'] !== 'free') $txt .= '·' . $s['cc'] . '职业';
        $txt .= '·BO' . $s['bo'] . ($s['ban'] ? '（含Ban）' : '');
        $parts[] = $txt;
    }
    return implode(' · ', $parts);
}

/** 单场赛制展示文案：单值 "BO3"；分轮表 "第1~2轮 BO3·4职业(＋Ban) · 第3轮 BO5" */
function best_of_text($ev) {
    $rows = rounds_list($ev);
    if ($rows) {
        $parts = [];
        foreach (round_segments($ev) as $s) {
            $txt = round_range_text($s['from'], $s['to']) . ' BO' . $s['bo'];
            if ($s['mode'] !== 'free') $txt .= '·' . $s['cc'] . '职业';
            if ($s['ban']) $txt .= '＋Ban';
            $parts[] = $txt;
        }
        return implode(' · ', $parts);
    }
    $list = best_ofs_list($ev);
    if (!$list) return 'BO' . (int)$ev['bestOf'];
    $seg = [];
    $n = count($list);
    $s = 0;
    for ($i = 0; $i < $n; $i++) {
        if ($i + 1 < $n && (int)$list[$i + 1] === (int)$list[$i]) continue;
        $bo = (int)$list[$i];
        $label = ($i === $n - 1 && $s < $n - 1)
            ? '第' . ($s + 1) . '轮起 BO' . $bo
            : '第' . ($s + 1) . ($i === $s ? '轮' : '~' . ($i + 1) . '轮') . ' BO' . $bo;
        $seg[] = $label;
        $s = $i + 1;
    }
    return implode(' · ', $seg);
}

/** 卡组模式名称 */
function deck_rule_label($r) {
    return $r === 'conquest' ? '征服（Conquest）' : ($r === 'kof' ? 'KOF 擂台' : 'BO 常规（自由组卡）');
}

/** 是否启用职业 Ban（全局开关） */
function ban_enabled($ev) { return !empty($ev['banEnabled']); }

/** 职业 Ban 自第几轮起启用（1 = 首轮起全程） */
function ban_start_round($ev) { return max(1, (int)($ev['banStartRound'] ?? 1)); }

/** 对阵所在轮次（缺省按赛事当前轮次，再兜底第 1 轮） */
function match_round_no($x, $ev) {
    $r = (int)($x['round'] ?? 0);
    if ($r < 1) $r = (int)($ev['round'] ?? 0);
    return $r < 1 ? 1 : $r;
}

/** 卡组模式的完整规则说明（按当前配置动态拼出；有分轮表时按轮段逐段说明） */
function deck_rule_desc($ev) {
    $rule = (string)$ev['deckRule'];
    /* 分段赛制：前段（单败）与后段（双败）各自一段赛制，逐段说明 */
    if (($ev['format'] ?? 'single') === 'mixed') {
        $c = mixed_cfg($ev);
        $seg = function ($r, $name) {
            $t = $name . '：' . ($r['mode'] === 'free' ? 'BO 常规' : deck_rule_label($r['mode']));
            if ($r['mode'] !== 'free') $t .= ' · 每方 ' . (int)$r['cc'] . ' 职业';
            $t .= ' · 单场 BO' . (int)$r['bo'];
            if (!empty($r['ban'])) $t .= ' · 开赛前双方各禁用对方 1 个职业';
            return $t;
        };
        return '分段赛制（同一赛事内自动衔接）：① ' . $seg($c['pre'], '前段单败（一路打到只剩 ' . (int)$c['size'] . ' 人）')
            . '；② ' . $seg($c['post'], '后段双败（' . (int)$c['size'] . ' 人起）')
            . '（' . (!empty($ev['gfReset']) ? '总决赛启用「决胜局」，败者组冠军须连胜两场夺冠' : '败者组冠军赢下总决赛即夺冠，不设决胜局') . '）。';
    }
    if (rounds_list($ev)) {
        $segs = round_segments($ev);
        // 全轮同一种模式（最常见）→ 先给该模式的通用规则，再附逐段细节
        $mode = null;
        foreach ($segs as $s) {
            if ($mode === null) $mode = $s['mode'];
            elseif ($mode !== $s['mode']) { $mode = null; break; }
        }
        if ($mode !== null) {
            if ($mode === 'free') {
                $base = 'BO 常规：单场多局制（先到胜场数者晋级，每场 BO 见对阵标注），对局卡组自由选择。';
            } elseif ($mode === 'conquest') {
                $base = '征服（Conquest）：按轮次配置，每方准备对应数量的不同职业标准卡组。对局获胜后该卡组不可再使用，先赢满本场胜场数（每场 BO 见对阵标注）的一方晋级。';
            } else {
                $base = 'KOF 擂台：按轮次配置，每方准备对应数量的不同职业标准卡组按序出战。胜者留在场上继续对战，败方更换下一套卡组，直到一方卡组全部用尽。';
            }
            $detail = [];
            foreach ($segs as $s) {
                $txt = round_range_text($s['from'], $s['to']);
                if ($mode !== 'free') $txt .= ' 每方 ' . $s['cc'] . ' 职业';
                $txt .= '，单场 BO' . $s['bo'];
                if ($s['ban']) $txt .= '，开赛前双方各禁用对方 1 个职业';
                $detail[] = $txt;
            }
            return $base . ' 分轮安排：' . implode('；', $detail) . '。';
        }
        // 各轮模式不同 → 逐段列明
        $detail = [];
        foreach ($segs as $s) {
            $txt = round_range_text($s['from'], $s['to']) . ' 采用 ' . deck_rule_label($s['mode']);
            if ($s['mode'] !== 'free') $txt .= '（每方 ' . $s['cc'] . ' 职业）';
            $txt .= '，单场 BO' . $s['bo'];
            if ($s['ban']) $txt .= '，开赛前双方各禁用对方 1 个职业';
            $detail[] = $txt;
        }
        return '本赛事按轮次采用不同卡组模式：' . implode('；', $detail)
            . '。对局获胜 / 晋级规则以对应模式的通用约定为准（对阵卡片上标注了该场 BO）。';
    }
    // 无分轮配置 → 全局模式说明
    if ($rule === 'free') {
        return 'BO 常规：单场多局制（先到胜场数者晋级，每场 BO 见对阵标注），对局卡组自由选择。';
    }
    $nTxt = '每方 ' . (int)$ev['deckCount'] . ' 个不同职业的标准卡组';
    if (ban_enabled($ev)) {
        $start = ban_start_round($ev);
        $nTxt .= $start <= 1
            ? '；开赛前双方各禁用对方 1 个职业，被禁职业本场不可使用'
            : '；自第 ' . $start . ' 轮起，开赛前双方各禁用对方 1 个职业，被禁职业本场不可使用';
    }
    if ($rule === 'conquest') {
        return '征服（Conquest）：' . $nTxt
            . '。对局获胜后该卡组不可再使用，先赢满本场胜场数（每场 BO 见对阵标注）的一方晋级。';
    }
    // kof
    return 'KOF 擂台：' . $nTxt
        . '按序出战，胜者留在场上继续对战，败方更换下一套卡组，直到一方卡组全部用尽。';
}

/** 本场双方是否都已提交 Ban */
function match_ban_done($x) {
    $ban = is_array($x['ban'] ?? null) ? $x['ban'] : [];
    return !empty($ban['A']) && !empty($ban['B']);
}

/** 对阵是否启用职业 Ban（按该轮配置；轮空 / 未配对场次不参与） */
function match_ban_enabled($x, $ev) {
    // 行级标记优先：分段赛制的双败阶段（以及历史行）逐场写入当时是否启用 Ban
    if (array_key_exists('banOn', $x)) {
        if (!empty($x['banOn']) && empty($x['bye']) && !empty($x['playerA']) && !empty($x['playerB'])) return true;
        return false;
    }
    // 圆桌赛：按该阶段落在「圆桌段」还是「出线赛段」判定（通常只有出线赛段启用 Ban）
    if (($ev['format'] ?? 'single') === 'roundtable') {
        if (empty($x['bye']) && !empty($x['playerA']) && !empty($x['playerB'])) {
            return round_ban_enabled($ev, match_round_no($x, $ev));
        }
        return false;
    }
    // 有分轮配置表时，视该轮是否设置 Ban 而定（设置表里该行 ban=0 即为不启用）
    if (rounds_list($ev)) {
        if (empty($x['bye']) && !empty($x['playerA']) && !empty($x['playerB'])) {
            return round_ban_enabled($ev, match_round_no($x, $ev));
        }
        return false;
    }
    // 旧逻辑：全局开关 + 起始轮
    if (!ban_enabled($ev)) return false;
    if (empty($x['bye']) && !empty($x['playerA']) && !empty($x['playerB'])) {
        return match_round_no($x, $ev) >= ban_start_round($ev);
    }
    return false;
}

/** 选手端 / 观众端展示的 Ban 视图（未公开前只给本人看自己的提交） */
function build_ban_view($x, $ev, $viewerUid = null) {
    if (!match_ban_enabled($x, $ev)) return null;   // 全局未开 / 未到启用轮次 / 轮空等无对手场次不参与
    $ban = is_array($x['ban'] ?? null) ? $x['ban'] : [];
    $a = $ban['A'] ?? null;
    $b = $ban['B'] ?? null;
    $open = !empty($a) && !empty($b);   // 双方提交后互相公开（观众也可见）
    $v = ['enabled' => true, 'open' => $open, 'my' => null, 'opp' => null];
    if ($open) {
        $v['a'] = ['done' => true, 'cls' => (int)$a['c']];
        $v['b'] = ['done' => true, 'cls' => (int)$b['c']];
    } else {
        $v['a'] = ['done' => !empty($a)];
        $v['b'] = ['done' => !empty($b)];
    }
    if ($viewerUid !== null && ($x['playerA'] !== null || $x['playerB'] !== null)) {
        $uid = (int)$viewerUid;
        $isA = $x['playerA'] !== null && (int)$x['playerA'] === $uid;
        $isB = $x['playerB'] !== null && (int)$x['playerB'] === $uid;
        if ($isA || $isB) {
            $my = $isA ? $a : $b;
            $op = $isA ? $b : $a;
            $v['my'] = ['done' => !empty($my), 'cls' => !empty($my) ? (int)$my['c'] : null];
            $v['opp'] = ['done' => !empty($op), 'cls' => ($open && !empty($op)) ? (int)$op['c'] : null];
        }
    }
    return $v;
}

/** 主办方可见的完整 Ban 视图 */
function build_admin_ban_view($x, $ev) {
    if (!match_ban_enabled($x, $ev)) return null;   // 全局未开 / 未到启用轮次 / 轮空等无对手场次不参与
    $ban = is_array($x['ban'] ?? null) ? $x['ban'] : [];
    $a = $ban['A'] ?? null;
    $b = $ban['B'] ?? null;
    return [
        'enabled' => true,
        'open' => !empty($a) && !empty($b),
        'a' => ['done' => !empty($a), 'cls' => !empty($a) ? (int)$a['c'] : null, 't' => !empty($a) ? ($a['t'] ?? '') : ''],
        'b' => ['done' => !empty($b), 'cls' => !empty($b) ? (int)$b['c'] : null, 't' => !empty($b) ? ($b['t'] ?? '') : ''],
    ];
}

/** 是否处于可报名阶段（开放开关为开，且尚未进入对阵） */
/**
 * 报名是否开放：手动开关 regOpen，或设置了 regOpenAt 且已到点（定时自动开放，无需人工开启）。
 * 注意：定时开放不写盘，避免并发写入；主办方在后台看到的状态与这里一致。
 */
function reg_is_open($ev) {
    if (($ev['stage'] ?? 'signup') !== 'signup') return false;
    if (!empty($ev['regOpen'])) return true;
    $at = trim((string)($ev['regOpenAt'] ?? ''));
    if ($at === '') return false;
    $t = strtotime($at);
    return ($t !== false && time() >= $t);
}

/**
 * 席位：main 正选 / sub 替补 / out 被顶替（弃赛）
 * 老数据没有 slot 字段，一律按正选处理，保证升级后行为不变。
 */
function slot_of($r) {
    $s = isset($r['slot']) ? (string)$r['slot'] : '';
    return ($s === 'sub' || $s === 'out') ? $s : 'main';
}

/**
 * 某场比赛里、某位选手占用的「签位键」—— 同一个人在同一轮（同一池）只应该有一场，
 * 战队全交叉赛则按「对手」判定（同一个人对同一对手只打一场）。
 * 用途：把重复报名账号的场次转记给保留账号时，判断会不会撞上目标账号已有的场次
 *       （撞上说明那是「多余签位」，该作废而不是转记，否则一个人在同一轮会冒出两场）。
 */
function match_slot_key($x, $fmt, $owner) {
    $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
    $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
    $opp = ($a === (int)$owner) ? $b : (($b === (int)$owner) ? $a : 0);
    if ($fmt === 'vsroll') return 'vs-' . $opp;
    return (int)$x['round'] . '|' . (string)($x['pool'] ?? '') . '|' . (string)($x['sec'] ?? '');
}

/**
 * 该 uid 在签表里是否已经输过（存在「已确认（confirmed）且胜者不是他」的场次）。
 * 用途：「剔除重复报名」判断保留账号能不能接管被剔除账号名下的签位 ——
 *      已经输掉比赛的账号不能借另一个账号的签位复活；反之，一场没打的账号
 *      （签位被「作废本场 / 换人」清空、或抽签时被当成重复账号排除）需要把签位补回给本人。
 */
function bracket_uid_eliminated($m, $uid) {
    $uid = (int)$uid;
    foreach ($m['list'] as $x) {
        if (($x['status'] ?? '') !== 'confirmed') continue;
        $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
        $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
        if ($a !== $uid && $b !== $uid) continue;
        if ((int)($x['winner'] ?? 0) !== $uid) return true;
    }
    return false;
}

/** 正选占位人数：仅统计正选（替补与已弃赛不占正选名额），非驳回状态都占名额 */
function reg_used_count($players) {
    $c = 0;
    foreach ($players['list'] as $r) {
        if (($r['status'] ?? '') === 'rejected') continue;
        if (slot_of($r) !== 'main') continue;
        $c++;
    }
    return $c;
}

/** 替补席已占人数 */
function sub_used_count($players) {
    $c = 0;
    foreach ($players['list'] as $r) {
        if (($r['status'] ?? '') === 'rejected') continue;
        if (slot_of($r) !== 'sub') continue;
        $c++;
    }
    return $c;
}

function sub_limit($ev) { return max(0, (int)($ev['subLimit'] ?? 0)); }

function sub_full($ev, $players) {
    $lim = sub_limit($ev);
    if ($lim <= 0) return true;          // 未启用替补
    return sub_used_count($players) >= $lim;
}

/** 报名人数是否已达上限（regLimit=0 表示不限制） */
function reg_full($ev, $players) {
    $limit = (int)$ev['regLimit'];
    if ($limit <= 0) return false;
    return reg_used_count($players) >= $limit;
}

/** 选手侧展示昵称：报名昵称 > 账号昵称 > 用户名 */
function display_name($u) {
    if (!empty($u['nick'])) return $u['nick'];
    if (!empty($u['n'])) return $u['n'];
    return $u['u'];
}

function find_reg_by_uid($players, $uid) {
    foreach ($players['list'] as &$r) {
        if ((int)$r['uid'] === (int)$uid) return $r;
    }
    return null;
}

function reg_by_uid_index($players, $uid) {
    foreach ($players['list'] as $i => $r) {
        if ((int)$r['uid'] === (int)$uid) return $i;
    }
    return -1;
}

/**
 * 战网 ID 归一化：用于「同一场赛事同一战网 ID 只能算一个人」的筛查。
 * 去首尾空白、忽略大小写、把全角井号/全角空格统一掉（「Ａbc＃1234」与「abc#1234」视为同一人）。
 */
function bt_key($bt) {
    $s = mb_strtolower(trim((string)$bt), 'UTF-8');
    if ($s === '') return '';
    $s = str_replace(['＃', '　', ' ', "\t", "\r", "\n"], ['#', '', '', '', '', ''], $s);
    return $s;
}

/**
 * 报名名单按「战网 ID」去重：一场赛事里同一个战网 ID 只保留一条有效报名。
 * 保留优先级：正选 > 替补 > 弃赛；同级取最早报名的（先来后到），也可由主办方指定（$opts['prefer']）。
 * 用途：① 抽签前筛查，避免同一人被当成两个人分别抽到不同对手；
 *       ② 报名管理里标出重复项，供主办方处理掉多余的那条。
 *
 * $opts['includeOut'] true 时把「已作废（弃赛）」的行也纳入比较 —— 用于主办方改选保留账号
 *   （把上一轮作废掉的账号重新捡回来）；默认排除，这样处理过一次后就不再重复告警。
 * $opts['prefer'] = [战网ID键 => uid] 由主办方指定该战网 ID 保留哪个账号。
 * $info 回传被忽略的明细：[{uid, battletag, keepUid, keepTime, wasOut}]；返回被忽略记录的下标数组。
 */
function regs_dedupe_by_bt($players, &$info = null, $opts = []) {
    $info   = [];
    $drop   = [];
    $incOut = !empty($opts['includeOut']);
    $prefer = (isset($opts['prefer']) && is_array($opts['prefer'])) ? $opts['prefer'] : [];
    $groups = [];
    foreach ($players['list'] as $i => $r) {
        if (($r['status'] ?? '') === 'rejected') continue;      // 已驳回的不占位，不参与比较
        /* 已作废的行默认不再参与判定：剔除处理过一次即视为已解决，后台不再一直挂「重复」告警。
           改选保留账号时必须重新纳入（includeOut），否则被作废的那个账号找不回来。 */
        if (slot_of($r) === 'out' && !$incOut) continue;
        $k = bt_key($r['battletag'] ?? '');
        if ($k === '') continue;
        $groups[$k][] = $i;
    }
    $slotRank = ['main' => 3, 'sub' => 2, 'out' => 1];
    foreach ($groups as $k => $idxs) {
        if (count($idxs) < 2) continue;
        $keep = null;
        /* 主办方指定了保留哪个账号：直接用（该账号必须在候选里） */
        if (isset($prefer[$k])) {
            foreach ($idxs as $i) {
                if ((int)$players['list'][$i]['uid'] === (int)$prefer[$k]) { $keep = $i; break; }
            }
            if ($keep !== null) $idxs = array_values(array_diff($idxs, [$keep]));
        }
        if ($keep === null) {
            usort($idxs, function ($p, $q) use ($players, $slotRank) {
                $sp = isset($slotRank[slot_of($players['list'][$p])]) ? $slotRank[slot_of($players['list'][$p])] : 0;
                $sq = isset($slotRank[slot_of($players['list'][$q])]) ? $slotRank[slot_of($players['list'][$q])] : 0;
                if ($sp !== $sq) return $sq - $sp;                                            // 正选优先保留
                return strcmp((string)($players['list'][$p]['time'] ?? ''), (string)($players['list'][$q]['time'] ?? ''));   // 先报名者优先
            });
            $keep = array_shift($idxs);
        }
        foreach ($idxs as $d) {
            $drop[] = $d;
            $info[] = [
                'uid'       => (int)$players['list'][$d]['uid'],
                'battletag' => (string)$players['list'][$d]['battletag'],
                'keepUid'   => (int)$players['list'][$keep]['uid'],
                'keepTime'  => (string)($players['list'][$keep]['time'] ?? ''),
                'wasOut'    => (slot_of($players['list'][$d]) === 'out'),
            ];
        }
    }
    return $drop;
}

/**
 * 本账号报名被作废时，找出「同一战网 ID 被保留参赛的账号」（供选手端提示：改用哪个账号继续参赛）。
 * 返回 {uid, username, nick} 或 null（没有其它有效账号 = 不是重复报名作废，而是被替补顶替等）。
 */
function dup_keep_of($players, $users, $uid, $bt) {
    $bk = bt_key((string)$bt);
    if ($bk === '') return null;
    foreach ($players['list'] as $r2) {
        if ((int)$r2['uid'] === (int)$uid) continue;
        if (($r2['status'] ?? '') === 'rejected') continue;
        if (slot_of($r2) === 'out') continue;
        if (bt_key((string)($r2['battletag'] ?? '')) !== $bk) continue;
        $ku = find_user_by_id($users, (int)$r2['uid']);
        return [
            'uid' => (int)$r2['uid'],
            'username' => $ku ? (string)$ku['u'] : ('#' . $r2['uid']),
            'nick' => $ku ? display_name($ku) : '',
        ];
    }
    return null;
}

/**
 * 同一战网 ID 的重复报名分组（含已作废的行），供后台展示「谁保留 / 谁作废 / 可改选」。
 * 每组：{bt, rows:[{uid,name,nick,slot,time,isKeep}], keepUid, processed}
 */
function dup_bt_groups($players, $umap) {
    $rows = [];
    foreach ($players['list'] as $i => $r) {
        if (($r['status'] ?? '') === 'rejected') continue;
        $k = bt_key($r['battletag'] ?? '');
        if ($k === '') continue;
        $rows[$k][] = $i;
    }
    /* 未处理时的系统建议（不把已作废的行算进来比较） */
    $sug = [];
    $di  = [];
    regs_dedupe_by_bt($players, $di);
    foreach ($di as $d) $sug[bt_key($d['battletag'])] = (int)$d['keepUid'];

    $out = [];
    foreach ($rows as $k => $idxs) {
        if (count($idxs) < 2) continue;
        $list = []; $keepUid = 0; $processed = false; $activeUid = 0;
        foreach ($idxs as $i) {
            $r   = $players['list'][$i];
            $u   = isset($umap[(int)$r['uid']]) ? $umap[(int)$r['uid']] : null;
            $s   = slot_of($r);
            if ($s === 'out') $processed = true;
            else $activeUid = (int)$r['uid'];
            $list[] = [
                'uid'  => (int)$r['uid'],
                'name' => $u ? (string)$u['u'] : ('#' . $r['uid']),
                'nick' => $u ? display_name($u) : ('选手#' . $r['uid']),
                'slot' => $s,
                'time' => (string)($r['time'] ?? ''),
                'outReason' => (string)($r['outReason'] ?? ''),
            ];
        }
        $keepUid = $processed ? $activeUid : (isset($sug[$k]) ? $sug[$k] : (int)$list[0]['uid']);
        foreach ($list as &$x1) { $x1['isKeep'] = ((int)$x1['uid'] === $keepUid); }
        unset($x1);
        $out[] = ['bt' => (string)$players['list'][$idxs[0]]['battletag'], 'rows' => $list,
                  'keepUid' => $keepUid, 'processed' => $processed];
    }
    return $out;
}

/** 抽签名单：只取「正选且已通过」的选手（替补与弃赛不参与抽签）；
 *  并按战网 ID 去重 —— 同一战网 ID 只算一个人，避免两个账号重复报名时被抽成两个签位。 */
function approved_uids($players) {
    $dup = regs_dedupe_by_bt($players);          // 重复报名的下标（保留优先级见函数说明）
    $ids = [];
    foreach ($players['list'] as $i => $r) {
        if ($r['status'] === 'approved' && slot_of($r) === 'main' && !in_array($i, $dup, true)) {
            $ids[] = (int)$r['uid'];
        }
    }
    return $ids;
}

/* ================= 登录态 ================= */

function is_admin() {
    logged_uid();                   // 触发长期令牌恢复（主办方后台的 30 天免登录）
    if (!empty($_SESSION['hs_admin'])) return true;
    // 管理员账号登录后同样放行（账号在 users.json 中标记 adm=1）
    $uid = isset($_SESSION['tu_uid']) ? (int)$_SESSION['tu_uid'] : 0;
    if ($uid) {
        $u = find_user_by_id(load_users(), $uid);
        if ($u && !empty($u['adm'])) return true;
    }
    return false;
}

/* 记住登录：把会话 cookie 延长 30 天（配合前端「记住登录」勾选） */
function keep_session_cookie() {
    $p = session_get_cookie_params();
    setcookie(session_name(), session_id(), time() + 30 * 86400, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
}

/* 退出时清除会话 cookie */
function drop_session_cookie() {
    $p = session_get_cookie_params();
    setcookie(session_name(), '', time() - 3600, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
}

function logged_uid() {
    if (isset($_SESSION['tu_uid'])) return (int)$_SESSION['tu_uid'];
    $k = keep_login_get();          // PHP session 被回收时，用长期令牌自动恢复登录
    if ($k) {
        keep_session_cookie();      // 顺手把会话 cookie 续成 30 天（防止被其它脚本降级成"关闭浏览器即失效"）
        if (!empty($k['admin'])) $_SESSION['hs_admin'] = true;
        if ($k['uid'] > 0) {
            $_SESSION['tu_uid'] = $k['uid'];
            return (int)$k['uid'];
        }
    }
    return null;
}

function need_login() {
    $uid = logged_uid();
    if (!$uid) err('请先登录', 401);
    return $uid;
}

function need_admin() {
    if (!is_admin()) err('未登录或权限不足，请先进入管理后台登录', 401);
}

/* ================= 战绩截图 ================= */

function decode_shot($data) {
    // 接受 data:image/png|jpeg|webp;base64,xxxx 或裸 base64
    $raw = (string)$data;
    $mime = 'jpeg';
    if (preg_match('#^data:image/(png|jpeg|jpg|webp);base64,#i', $raw, $m)) {
        $map = ['png' => 'png', 'jpeg' => 'jpeg', 'jpg' => 'jpeg', 'webp' => 'webp'];
        $mime = $map[strtolower($m[1])];
        $raw = preg_replace('#^data:image/[a-z]+;base64,#i', '', $raw);
    } else {
        $raw = preg_replace('/\s+/', '', $raw);
    }
    $bin = base64_decode($raw, true);
    if ($bin === false || $bin === '') return null;
    if (strlen($bin) > 2.5 * 1024 * 1024) return null; // 单张上限 2.5MB
    return ['bin' => $bin, 'ext' => $mime];
}

function delete_report_shots($rpt) {
    global $upDir;
    if (!is_array($rpt) || empty($rpt['shots'])) return;
    foreach ($rpt['shots'] as $f) {
        $f = basename((string)$f);
        $p = $upDir . '/' . $f;
        if (is_file($p)) @unlink($p);
    }
}

function serve_media_file($path, $ext) {
    if (!is_file($path)) err('文件不存在', 404);
    $map = ['png' => 'image/png', 'jpeg' => 'image/jpeg', 'jpg' => 'image/jpeg', 'webp' => 'image/webp'];
    header('Content-Type: ' . (isset($map[$ext]) ? $map[$ext] : 'application/octet-stream'));
    header('Content-Length: ' . filesize($path));
    header('X-Content-Type-Options: nosniff');
    readfile($path);
    exit;
}

/* ================= 对阵 ================= */

function round_label($round, $rounds) {
    $participants = pow(2, $rounds - $round + 1); // 该轮人数
    $names = [2 => '决赛', 4 => '半决赛', 8 => '四分之一决赛', 16 => '八分之一决赛'];
    if (isset($names[$participants])) return $names[$participants];
    return '第 ' . $round . ' 轮';
}

/** 单败淘汰对阵生成：从报名通过的 uid 列表随机抽签，生成第 1 轮（含轮空） */
function bracket_generate($ev, $players) {
    $uids = approved_uids($players);
    $n = count($uids);
    if ($n === 0) err('暂无已通过的报名选手，无法生成对阵');
    if ($n === 1) {
        // 仅 1 人：直接作为冠军
        $ev['stage'] = 'finished';
        $ev['champion'] = (int)$uids[0];
        $ev['round'] = 0;
        save_event($ev);
        json_write_matches_empty();
        ok(['message' => '当前只有 1 名已确认选手，已直接判定为冠军', 'stage' => $ev['stage']]);
    }

    $cstat = null;
    $uids  = clan_shuffle_uids($uids, $cstat);   // 同战队规避：重排后再按顺序两位成对
    $rounds = (int)ceil(log($n, 2));
    $size   = (int)pow(2, $rounds);
    $pairs  = (int)($size / 2);   // 第一轮对局槽位数
    $byes   = $size - $n;         // 轮空人数
    $byeSet = de_bye_slots($pairs, $byes);   // 轮空均匀铺开：第二轮为「轮空晋级者 vs 首轮胜者」，避免轮空扎堆
    $list   = [];
    $it     = 0;
    for ($pos = 1; $pos <= $pairs; $pos++) {
        if (isset($byeSet[$pos])) {
            // 轮空：单人参对，直接晋级
            $uid = (int)$uids[$it++];
            $list[] = [
                'id' => 0, 'round' => 1, 'pos' => $pos, 'label' => '第 1 轮',
                'playerA' => $uid, 'playerB' => null,
                'status' => 'bye', 'winner' => $uid, 'scoreA' => null, 'scoreB' => null,
                'reportA' => null, 'reportB' => null,
                'decided' => 'bye', 'note' => '轮空，自动晋级', 'admin' => [], 'time' => now_str(), 'updated' => now_str(),
            ];
        } else {
            $a = (int)$uids[$it++];
            $b = (int)$uids[$it++];
            $list[] = [
                'id' => 0, 'round' => 1, 'pos' => $pos, 'label' => '第 1 轮',
                'playerA' => $a, 'playerB' => $b,
                'status' => 'pending', 'winner' => null, 'scoreA' => null, 'scoreB' => null,
                'reportA' => null, 'reportB' => null,
                'decided' => '', 'note' => '', 'admin' => [], 'time' => now_str(), 'updated' => now_str(),
            ];
        }
    }

    $m = ['meta' => ['size' => $size, 'rounds' => $rounds], 'list' => $list];
    assign_ids($m);
    $okw = json_write($GLOBALS['matchesFile'], $m);
    if (!$okw) err('写入对阵数据失败，请检查赛事数据目录写权限');

    $ev['stage'] = 'active';
    $ev['round'] = 1;
    $ev['champion'] = null;
    save_event($ev);
    return ['rounds' => $rounds, 'size' => $size, 'players' => $n, 'clan' => $cstat];
}

/**
 * 战队全交叉净胜赛对阵生成：两队各 N 人（默认 8），每人与对方战队全员各一场，共 N×N 场。
 * · 名单在对阵生成时快照进 meta.roster，赛中被改队名 / 换队也不影响已生成的场次；
 * · 全部场次同属「第 1 轮」，打完即出净胜榜，没有轮次推进逻辑。
 */
function bracket_generate_vsroll($ev, $players) {
    $teams = vs_teams_view($ev);
    if (count($teams) < 2) err('战队赛需要先在「赛事设置 → 对阵赛制」配置 A / B 两支战队名称');
    $size  = vsroll_cfg($ev)['teamSize'];
    $nameA = $teams[0]['name']; $nameB = $teams[1]['name'];

    $dupIdx = regs_dedupe_by_bt($players);     // 同一战网 ID 只算一个人（防两个账号重复报名）
    $byTeam = ['A' => [], 'B' => []];
    foreach ($players['list'] as $i => $r) {
        if ($r['status'] !== 'approved' || slot_of($r) !== 'main') continue;   // 只取正选已通过
        if (in_array($i, $dupIdx, true)) continue;
        $k = strtoupper(trim((string)($r['team'] ?? '')));
        if ($k !== 'A' && $k !== 'B') continue;
        $byTeam[$k][] = (int)$r['uid'];
    }
    $na = count($byTeam['A']); $nb = count($byTeam['B']);
    if ($na === 0 || $nb === 0) {
        err('两队都要有已通过的正选选手（当前 ' . $nameA . ' ' . $na . ' 人 / ' . $nameB . ' ' . $nb . ' 人）'
            . '，请在「报名管理」确认选手已选队并通过审核');
    }
    if ($na !== $size || $nb !== $size) {
        err('两队人数需各为 ' . $size . ' 人（当前 ' . $nameA . ' ' . $na . ' 人 / ' . $nameB . ' ' . $nb . ' 人）。'
            . '请补齐报名，或在「赛事设置 → 战队全交叉赛」调整「每队人数」');
    }

    $bo = (int)$ev['bestOf'];
    if (!in_array($bo, [1, 3, 5, 7], true)) $bo = 5;
    $list = []; $seq = 0;
    foreach ($byTeam['A'] as $a) {
        foreach ($byTeam['B'] as $b) {
            $seq++;
            $list[] = [
                'id' => 0, 'round' => 1, 'pos' => $seq, 'pr' => $seq,
                'label'   => $nameA . ' vs ' . $nameB,
                'playerA' => $a, 'playerB' => $b,
                'status'  => 'pending', 'winner' => null, 'scoreA' => null, 'scoreB' => null,
                'reportA' => null, 'reportB' => null,
                'decided' => '', 'note' => '', 'admin' => [],
                'bo'      => $bo,
                'time'    => now_str(), 'updated' => now_str(),
            ];
        }
    }

    $m = [
        'meta' => [
            'format'   => 'vsroll',
            'size'     => $seq,
            'rounds'   => 1,
            'teamSize' => $size,
            'roster'   => ['A' => $byTeam['A'], 'B' => $byTeam['B']],
            'teams'    => ['A' => $nameA, 'B' => $nameB],
        ],
        'list' => $list,
    ];
    assign_ids($m);
    if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限');

    $ev['stage']    = 'active';
    $ev['round']    = 1;
    $ev['champion'] = null;
    save_event($ev);
    return ['rounds' => 1, 'size' => $seq, 'players' => $na + $nb, 'cross' => $na . '×' . $nb];
}

function json_write_matches_empty() {
    global $matchesFile;
    return json_write($matchesFile, ['meta' => ['size' => 0, 'rounds' => 0], 'list' => []]);
}

function assign_ids(&$m) {
    $seq = 0;
    foreach ($m['list'] as &$x) $x['id'] = ++$seq;
    $m['seq'] = $seq;
}

/** 仅给 id 缺失（<= 0）的新增行补发全局自增 id，不重排既有场次的 id。
 *  双败 / 分组双败引擎（de_advance / ge_advance）动态追加阶段行时使用 de_blank_row 默认 id=0，
 *  若连续创建多个阶段而不补发 id，会出现多场 id=0：前端按 id 定位、后端 match_find 都会
 *  命中第一场 id=0，导致「点开判定/详情却显示别的对局」。返回是否补发过。 */
function assign_new_ids(&$m) {
    $max = (int)($m['seq'] ?? 0);
    foreach ($m['list'] as $x) {
        $i = (int)($x['id'] ?? 0);
        if ($i > $max) $max = $i;
    }
    $next = $max + 1;
    $dirty = false;
    foreach ($m['list'] as &$x) {
        if ((int)($x['id'] ?? 0) <= 0) { $x['id'] = $next++; $dirty = true; }
    }
    unset($x);
    if ($dirty) $m['seq'] = $next - 1;
    return $dirty;
}

function save_matches($m) {
    global $matchesFile;
    return json_write($matchesFile, $m);
}

function match_status_text($x) {
    switch ($x['status']) {
        case 'pending':  return $x['reportA'] ? '等待对手上报' : ($x['reportB'] ? '等待对手上报' : '待开赛');
        case 'disputed': return '数据不一致 · 争议';
        case 'confirmed': return $x['decided'] === 'admin' ? '主办方已判定' : '双方一致 · 成绩通过';
        case 'bye':      return '轮空';
    }
    return $x['status'];
}

function match_find($m, $id) {
    foreach ($m['list'] as $i => $x) {
        if ((int)$x['id'] === (int)$id) return $i;
    }
    return -1;
}

/* ================= 分段赛制（format = mixed）=================
 * 前段：单败淘汰，用「前段赛制」打完；打到只剩「转入双败人数」(size) 时，
 *       在同一赛事内自动转入双败（后段赛制），前段对阵作为历史保留。
 * 说明：前段历史行的轮次号统一 +100（避免与双败阶段序号冲突）、
 *       并逐场写入当时的 BO / 职业数 / Ban 标记（行级覆盖，历史显示不会串味）。 */

/** 分段赛制默认配置 */
function mixed_default_cfg() {
    return [
        'size' => 8,                                                          // 转入双败的人数（4 / 8 / 16 / 32）
        'pre'  => ['mode' => 'conquest', 'cc' => 2, 'bo' => 3, 'ban' => false],  // 前段（单败）
        'post' => ['mode' => 'conquest', 'cc' => 4, 'bo' => 5, 'ban' => false],  // 后段（双败）
    ];
}

/** 单段赛制规范化 */
function mixed_rule_norm($r, $def) {
    $r = is_array($r) ? $r : [];
    $mode = (string)($r['mode'] ?? $def['mode']);
    if (!in_array($mode, ['free', 'conquest', 'kof'], true)) $mode = $def['mode'];
    $cc = max(1, min(6, (int)($r['cc'] ?? $def['cc'])));
    $bo = (int)($r['bo'] ?? $def['bo']);
    if (!in_array($bo, [1, 3, 5, 7], true)) $bo = $def['bo'];
    return ['mode' => $mode, 'cc' => $cc, 'bo' => $bo, 'ban' => !empty($r['ban'])];
}

/** 分段赛制配置（已规范化） */
function mixed_cfg($ev) {
    $d = mixed_default_cfg();
    $c = is_array($ev['staged'] ?? null) ? $ev['staged'] : [];
    $sz = (int)($c['size'] ?? $d['size']);
    $d['size'] = in_array($sz, [4, 8, 16, 32], true) ? $sz : 8;
    $d['pre']  = mixed_rule_norm($c['pre'] ?? [], $d['pre']);
    $d['post'] = mixed_rule_norm($c['post'] ?? [], $d['post']);
    return $d;
}

/** 给一组对阵行写入指定赛制（行级覆盖：BO / 职业数 / Ban） */
function mixed_stamp_rows(&$rows, $rule) {
    foreach ($rows as &$r) {
        if (!is_array($r)) continue;
        $r['bo']    = (int)$rule['bo'];
        $r['cc']    = (int)$rule['cc'];
        $r['mode']  = (string)$rule['mode'];
        $r['banOn'] = !empty($rule['ban']);
    }
    unset($r);
}

/** 分段赛制：把前段单败的历史行封存（打标记 + 轮次 +100），避免与双败阶段序号冲突 */
function mixed_archive_single_rows(&$m, $preRule, $uptoRound) {
    foreach ($m['list'] as &$r) {
        $rd = (int)$r['round'];
        if ($rd < 1 || $rd > (int)$uptoRound) continue;
        $r['bo']    = (int)$preRule['bo'];
        $r['cc']    = (int)$preRule['cc'];
        $r['mode']  = (string)$preRule['mode'];
        $r['banOn'] = !empty($preRule['ban']);
        $r['round'] = 100 + $rd;
        $r['archive'] = 1;
    }
    unset($r);
}

/** 分段赛制：前段打到只剩 size 人 → 生成双败阶段（固定种子，与对阵树顺序一致，不重抽） */
function mixed_to_double(&$ev, &$m, $winners, $fromRound) {
    $cfg = is_array($m['meta']['staged'] ?? null) ? $m['meta']['staged'] : mixed_cfg($ev);
    $size = (int)$cfg['size'];
    if (count($winners) !== $size) return 0;
    ksort($winners);
    $seeds = array_values($winners);

    mixed_archive_single_rows($m, $cfg['pre'], $fromRound);

    $pi = de_plan($size);
    if (!$pi || empty($pi['phases'])) return 0;
    $rows = de_build_w1($seeds, (int)$pi['size'], 1, $pi['phases'][0]['label']);
    mixed_stamp_rows($rows, $cfg['post']);
    $now = now_str();
    foreach ($rows as &$r) {
        $r['time'] = $now; $r['updated'] = $now;
        $r['note'] = '分段赛制：前段出线后转入双败（固定种子）';
    }
    unset($r);

    $m['list'] = array_merge($m['list'], $rows);
    $m['meta']['format'] = 'double';            // 运行态：已进入双败阶段
    $m['meta']['plan']   = $pi['phases'];
    $m['meta']['k']      = (int)$pi['k'];
    $m['meta']['dbSize'] = (int)$pi['size'];
    assign_ids($m);

    /* 全局赛制随阶段切到「后段」：保证赛事手册 / 交牌表默认值等与当前阶段一致 */
    $ev['deckRule']      = (string)$cfg['post']['mode'];
    $ev['deckCount']     = (int)$cfg['post']['cc'];
    $ev['bestOf']        = (int)$cfg['post']['bo'];
    $ev['banEnabled']    = !empty($cfg['post']['ban']);
    $ev['banStartRound'] = 1;
    $ev['rounds']        = [];
    $ev['round']         = 1;                   // 双败阶段序号（de_advance 以它为阶段指针）
    return count($rows);
}

/** 检查某一轮是否全部结束；若结束则生成下一轮（由主办方点「开启下一轮」触发），直到对局无法继续 */
function try_advance($m, $ev, $fromRound) {
    $rounds = (int)$m['meta']['rounds'];
    $list = &$m['list'];

    $currentRound = $fromRound;
    while ($currentRound < $rounds) {
        $roundDone = true;
        foreach ($list as $x) {
            if ((int)$x['round'] !== $currentRound) continue;
            if (!in_array($x['status'], ['confirmed', 'bye'], true)) { $roundDone = false; break; }
        }
        if (!$roundDone) break;

        // 收集该轮每个槽位(pos)的胜者
        $winners = [];
        foreach ($list as $x) {
            if ((int)$x['round'] === $currentRound && $x['winner'] !== null) {
                $winners[(int)$x['pos']] = (int)$x['winner'];
            }
        }

        /* 分段赛制：打到「转入双败人数」→ 在同一赛事内转入双败阶段（不再生成单败下一轮） */
        if (!empty($m['meta']['staged']) && count($winners) <= (int)$m['meta']['staged']['size']) {
            $n = mixed_to_double($ev, $m, $winners, $currentRound);
            if ($n > 0) {
                save_matches($m);
                save_event($ev);
                return;                       // 双败引擎（de_advance）接管后续阶段
            }
        }

        // 按 pos 1..count 排序生成下一轮
        $next = $currentRound + 1;
        $cnt = (int)($rounds >= 1 ? pow(2, $rounds - $currentRound) : 0); // 本轮胜者数
        $created = [];
        for ($p = 1; $p <= $cnt; $p += 2) {
            $a = isset($winners[$p]) ? $winners[$p] : null;
            $b = isset($winners[$p + 1]) ? $winners[$p + 1] : null;
            $created[] = [
                'id' => 0, 'round' => $next, 'pos' => (int)(($p + 1) / 2), 'label' => round_label($next, $rounds),
                'playerA' => $a, 'playerB' => $b,
                'status' => 'pending', 'winner' => null, 'scoreA' => null, 'scoreB' => null,
                'reportA' => null, 'reportB' => null,
                'decided' => '', 'note' => '', 'admin' => [], 'time' => now_str(), 'updated' => now_str(),
            ];
        }
        // 仅追加下一轮（当前轮保持）
        $list = array_merge($list, $created);
        assign_ids($m);
        save_matches($m);

        $ev['round'] = $next;
        save_event($ev);
        $currentRound = $next;
    }

    // 决赛结束后判定冠军（仅单败阶段；转入双败后由 de_advance 判定冠军）
    $finalDone = false;
    if (($m['meta']['format'] ?? 'single') !== 'single') return;
    foreach ($list as $x) {
        if ((int)$x['round'] === $rounds && in_array($x['status'], ['confirmed', 'bye'], true) && $x['winner'] !== null) {
            $finalDone = true;
            if ($ev['stage'] !== 'finished' || (int)$ev['champion'] !== (int)$x['winner']) {
                $ev['stage'] = 'finished';
                $ev['champion'] = (int)$x['winner'];
                save_event($ev);
            }
        }
    }
}

/** 一场比赛出结果后的公共处理：仅确保落盘。
 *  轮次推进不再自动执行 —— 由主办方在后台点「开启下一轮」后手动推进（见 next_round）。 */
function on_match_settled($matchId) {
    $m = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) return;
    save_matches($m); // 确保落盘
    // 双败 / 分组双败：自动推进（当前阶段全部出结果后自动创建后续阶段 / 判定冠军）
    $fmt = $m['meta']['format'] ?? 'single';
    if (in_array($fmt, ['double', 'grouped', 'roundtable'], true) && !empty($m['list'])) {
        $ev = load_event();
        if (($ev['stage'] ?? '') === 'active') {
            if ($fmt === 'double') de_advance($ev, $m);
            elseif ($fmt === 'grouped') ge_advance($ev, $m);
            else rt_advance($ev, $m, rt_cfg($ev));
            assign_new_ids($m); // 推进创建的行初始 id=0，须补发唯一 id，避免前端按 id 取到错误场次
            save_matches($m);
            save_event($ev);
        }
    }
}

/** 双败赛制：生成第 1 阶段对阵（胜者组第 1 轮），后续阶段随赛果自动生成 */
function bracket_generate_double($ev, $players) {
    $uids = approved_uids($players);
    $n = count($uids);
    if ($n === 0) err('暂无已通过的报名选手，无法生成对阵');
    if ($n === 1) {
        if (!json_write_matches_empty()) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
        $ev['stage'] = 'finished';
        $ev['round'] = 0;
        $ev['champion'] = (int)$uids[0];
        if (!save_event($ev)) err('保存赛事状态失败，请检查赛事数据目录写权限', 500);
        ok(['message' => '当前仅 1 名已确认选手，已直接判定为冠军']);
    }

    shuffle($uids);
    if ($n === 2) {
        // 2 人时本质上即一场总决赛
        $size = 2; $k = 1;
        $plan = [['pool' => 'W', 'pr' => 1, 'label' => '胜者组决赛', 'cards' => 1]];
    } else {
        $pi = de_plan($n);
        $size = $pi['size']; $k = $pi['k']; $plan = $pi['phases'];
    }

    $list = de_build_w1($uids, $size, 1, $plan[0]['label']);
    $now = now_str();
    foreach ($list as &$r) { $r['time'] = $now; $r['updated'] = $now; }
    unset($r);
    $m = [
        'meta' => ['size' => $size, 'rounds' => count($plan), 'format' => 'double', 'k' => $k, 'plan' => $plan],
        'list' => $list,
    ];
    assign_ids($m);
    if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);

    $ev['stage'] = 'active';
    $ev['round'] = 1;
    $ev['champion'] = null;
    if (!save_event($ev)) err('保存赛事状态失败，请检查赛事数据目录写权限', 500);
    return ['rounds' => count($plan), 'size' => $size, 'players' => $n];
}

/** 分组双败赛制：随机分小组（32 人 → A/B/C/D 各 8 人），先逐组小组双败出线，再进入决赛日。
 *  生成时只创建第 1 组的首轮对阵，后续随赛果自动推进（见 ge_advance）。 */
function bracket_generate_grouped($ev, $players) {
    $uids = approved_uids($players);
    $n = count($uids);
    if ($n === 0) err('暂无已通过的报名选手，无法生成对阵');
    if ($n === 1) {
        if (!json_write_matches_empty()) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
        $ev['stage'] = 'finished';
        $ev['round'] = 0;
        $ev['champion'] = (int)$uids[0];
        if (!save_event($ev)) err('保存赛事状态失败，请检查赛事数据目录写权限', 500);
        ok(['message' => '当前仅 1 名已确认选手，已直接判定为冠军']);
    }

    $cstat = null;
    $uids  = clan_shuffle_uids($uids, $cstat);   // 同战队规避：重排后再按顺序分组 / 成对，同战队会尽量分散到不同组
    $geMeta = ge_build_meta($uids);
    $meta = [
        'size' => $n,
        'rounds' => count($geMeta['phases']),
        'format' => 'grouped',
        'sections' => $geMeta['sections'],
        'phases' => $geMeta['phases'],
        'hasFinal' => $geMeta['hasFinal'],
    ];
    $m = ['meta' => $meta, 'list' => []];
    // 各小组并行：同时打开每个小组的第一阶段（决赛日待各组出线后自动开启）
    $now = now_str();
    foreach ($geMeta['sections'] as $sec) {
        if ($sec['kind'] !== 'group') continue;
        foreach ($geMeta['phases'] as $i => $ph) {
            if (($ph['sec'] ?? '') !== $sec['id']) continue;
            $rows = ge_phase_rows($m, $i + 1, $ph);
            ge_assign_plan_ids($m, $ph, $rows);   // 按全赛事计划写流水号，跨组不再与占位来源编号错位
            foreach ($rows as &$r) { $r['time'] = $now; $r['updated'] = $now; }
            unset($r);
            $m['list'] = array_merge($m['list'], $rows);
            break;   // 每组只开第一阶段（首轮）
        }
    }
    // seq = 计划总场次数：后续动态追加的阶段（如总决赛决胜局）从计划之后续编
    $acc = 0;
    foreach ($geMeta['phases'] as $ph) $acc += (int)($ph['cards'] ?? 0);
    $m['seq'] = $acc;
    if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);

    $ev['stage'] = 'active';
    $ev['round'] = 1;
    $ev['champion'] = null;
    if (!save_event($ev)) err('保存赛事状态失败，请检查赛事数据目录写权限', 500);
    $groups = [];
    foreach ($geMeta['sections'] as $s) if ($s['kind'] === 'group') $groups[] = $s['name'];
    return ['rounds' => count($geMeta['phases']), 'size' => $n, 'players' => $n,
            'groups' => implode(' / ', $groups), 'hasFinal' => $geMeta['hasFinal'], 'clan' => $cstat];
}

/** 圆桌赛制：随机分桌（32 人 → A/B/C/D 四桌、每桌 8 人），各桌同步打「桌内双败」，
 *  每桌决出 2 名出线者（桌内决赛胜者 = 胜者组出线、负者 = 败者组出线），
 *  全部出线后进入出线赛段（八强）单败。生成时只开各桌首个阶段，后续随赛果自动推进（见 rt_advance）。 */
function bracket_generate_roundtable($ev, $players) {
    $uids = approved_uids($players);
    $n = count($uids);
    if ($n === 0) err('暂无已通过的报名选手，无法生成对阵');
    if ($n === 1) {
        if (!json_write_matches_empty()) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
        $ev['stage'] = 'finished';
        $ev['round'] = 0;
        $ev['champion'] = (int)$uids[0];
        if (!save_event($ev)) err('保存赛事状态失败，请检查赛事数据目录写权限', 500);
        ok(['message' => '当前仅 1 名已确认选手，已直接判定为冠军']);
    }

    $cfg = rt_cfg($ev);
    $cstat = null;
    $uids  = clan_shuffle_uids($uids, $cstat);   // 同战队规避：重排后再按顺序分桌，同战队会尽量分散到不同桌
    $rtMeta = rt_build_meta($uids, $cfg);
    $meta = [
        'size' => $n,
        'rounds' => count($rtMeta['phases']),
        'format' => 'roundtable',
        'sections' => $rtMeta['sections'],
        'phases' => $rtMeta['phases'],
        'hasFinal' => $rtMeta['hasFinal'],
        'qualify' => $cfg['qualify'],
        'finSize' => (int)$rtMeta['finSize'],
    ];
    $m = ['meta' => $meta, 'list' => []];
    /* 分桌排阵改为「草稿 → 发布」两段式（见 roundtable_engine.php）：
       · 无预选段：分桌结果生成时即已确定 → 落一份草稿，等主办方在后台预览确认后再发布开赛；
       · 有预选段：先由 rt_advance 打开预选首轮，预选打完时自动生成草稿，同样待发布。 */
    if ((int)$rtMeta['prelimRounds'] === 0) {
        $m['meta']['tableDraft'] = rt_split_tables($uids, rt_table_sections($m['meta']));
        // 赛区里不再保留成员：state 接口会下发 sections，避免未发布的排阵提前泄露给选手
        foreach ($m['meta']['sections'] as &$s) {
            if (($s['kind'] ?? '') === 'table') $s['members'] = [];
        }
        unset($s);
    }
    // seq = 计划总场次数
    $acc = 0;
    foreach ($rtMeta['phases'] as $ph) $acc += (int)($ph['cards'] ?? 0);
    $m['seq'] = $acc;

    /* 回写分段分界：预选赛段 / 圆桌段阶段数、出线赛段人数 —— 供 round_config 按阶段取对应赛制 */
    $rt = is_array($ev['roundtable'] ?? null) ? $ev['roundtable'] : [];
    $rt['prelimRounds'] = (int)$rtMeta['prelimRounds'];
    $rt['tableRounds']  = (int)$rtMeta['tableRounds'];
    $rt['finSize']      = (int)$rtMeta['finSize'];
    $ev['roundtable']   = $rt;

    $ev['stage'] = 'active';
    $ev['round'] = 1;
    $ev['champion'] = null;

    /* 有预选段时这里会打开预选首轮；无预选段则只留草稿，暂无对局，等发布 */
    rt_advance($ev, $m, $cfg);
    assign_new_ids($m);

    if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
    if (!save_event($ev)) err('保存赛事状态失败，请检查赛事数据目录写权限', 500);
    $tables = [];
    foreach ($rtMeta['sections'] as $s) if (($s['kind'] ?? '') === 'table') $tables[] = $s['name'];
    return ['rounds' => count($rtMeta['phases']), 'size' => $n, 'players' => $n,
            'tables' => implode(' / ', $tables), 'qualify' => $cfg['qualify'],
            'finSize' => (int)$rtMeta['finSize'],
            'prelimRounds' => (int)$rtMeta['prelimRounds'],
            'preSize' => (int)$rtMeta['preSize'],
            'toSize' => (int)$rtMeta['toSize'],
            'hasFinal' => $rtMeta['hasFinal'], 'clan' => $cstat,
            /* 分桌草稿是否已就绪待发布（有预选段时生成当刻还没有，等预选打完才会出现） */
            'draftReady' => !empty($m['meta']['tableDraft'])];
}

/* ---------- 圆桌赛分桌排阵：后台预览视图（仅存在草稿时有值；不暴露给选手端） ---------- */
function rt_draft_view($m, $ev) {
    $meta = is_array($m['meta'] ?? null) ? $m['meta'] : [];
    if (($meta['format'] ?? '') !== 'roundtable') return null;
    if (empty($meta['tableDraft']) || !is_array($meta['tableDraft'])) return null;
    $umap    = users_map(load_users());
    $players = load_players();
    $clan    = load_clan();
    $names   = is_array($clan['names'] ?? null) ? $clan['names'] : [];
    $aliases = is_array($clan['aliases'] ?? null) ? $clan['aliases'] : [];
    $tables  = [];
    foreach (rt_table_sections($meta) as $s) {
        $mem  = array_map('intval', (array)($meta['tableDraft'][$s['id']] ?? []));
        $rows = [];
        foreach ($mem as $u) {
            $x = isset($umap[$u]) ? $umap[$u] : null;
            $rows[] = [
                'uid'       => $u,
                'nick'      => $x ? display_name($x) : ('选手#' . $u),
                'battletag' => $x ? (string)($x['bt'] ?? '') : '',
                'clan'      => clan_of_uid($u, $players, $umap, $names, $aliases),
            ];
        }
        $tables[] = ['id' => $s['id'], 'name' => $s['name'], 'size' => (int)$s['size'], 'players' => $rows];
    }
    return [
        'tables'  => $tables,
        'qualify' => (int)rt_cfg($ev)['qualify'],
        'finalName' => rt_fin_name((int)($meta['finSize'] ?? 0)),
    ];
}

/** 校验一份分桌结果：每桌人数正确 + 无重复 + 与参赛 / 晋级名单一致；不通过直接报错中止 */
function rs_validate_draft($m, $arr) {
    $tables = rt_table_sections($m['meta']);
    foreach ($tables as $s) {
        $mem = array_map('intval', (array)($arr[$s['id']] ?? []));
        if (count($mem) !== (int)$s['size']) {
            err($s['name'] . ' 需要正好 ' . (int)$s['size'] . ' 人（当前 ' . count($mem) . ' 人）');
        }
    }
    $flat = [];
    foreach ($tables as $s) {
        foreach ((array)($arr[$s['id']] ?? []) as $u) { $u = (int)$u; if ($u > 0) $flat[] = $u; }
    }
    if (count($flat) !== count(array_unique($flat))) err('排阵有重复选手，请检查后重试（或点「重新随机分桌」）');
    $src = rt_draft_source($m);
    if (count($src)) {
        $a = array_values(array_unique(array_map('intval', $src)));
        $b = array_values(array_unique($flat));
        sort($a); sort($b);
        if ($a !== $b) err('排阵选手与参赛 / 晋级名单不一致（可能有人遗漏或多余），请点「重新随机分桌」后再调整');
    }
}

/* ================= 返回视图 ================= */

function users_map($users) {
    $map = [];
    foreach ($users['users'] as $u) $map[(int)$u['id']] = $u;
    return $map;
}

/** 公开的选手信息卡 */
function public_player($uid, $reg, $umap) {
    $u = isset($umap[(int)$uid]) ? $umap[(int)$uid] : null;
    return [
        'uid' => (int)$uid,
        'nick' => $u ? display_name($u) : '选手#' . $uid,
        'name' => $u ? $u['u'] : '',
        'battletag' => isset($reg['battletag']) ? $reg['battletag'] : '',
        'server' => isset($reg['server']) ? $reg['server'] : '',
        'team' => isset($reg['team']) ? (string)$reg['team'] : '',
    ];
}

/* ================= 选手介绍卡（赛事页「选手介绍」展示用）=================
 * 选手自助提交：照片 + 炉石年龄 + 最好比赛成绩 + 比赛宣言；
 * 提交后 status=pending，主办方在「报名管理」里通过/驳回，approved 才在赛事页展示。
 * 图片存在本场 uploads/ 目录（文件名以 card 开头），通过公开的 card_media 读取。
 */
function card_default() {
    return ['photo' => '', 'age' => '', 'best' => '', 'motto' => '',
            'status' => '', 'reason' => '', 'at' => '', 'atBy' => ''];
}

/** 全局「选手资料」（个人中心维护，全赛事共用的选手卡默认值）：
 *  照片存站点级 data/profile_photos/（文件名 u{uid}_…），通过 profile_media 读取；
 *  炉石年龄 / 最好比赛成绩 / 比赛宣言为纯文本，提交某场「我的选手卡」时自动带入。
 *  注意：每条选手卡仍按赛事独立审核，互不影响——这里只是「默认值/统一素材」，不是审批结果。 */
function user_pp_default() {
    return ['photo' => '', 'age' => '', 'best' => '', 'motto' => ''];
}
function user_pp($users, $uid) {
    $u = find_user_by_id($users, $uid);
    $d = user_pp_default();
    if (!$u) return $d;
    $pp = (isset($u['pp']) && is_array($u['pp'])) ? $u['pp'] : [];
    foreach ($d as $k => $v) if (array_key_exists($k, $pp)) $d[$k] = is_string($pp[$k]) ? $pp[$k] : $v;
    return $d;
}

/** 归一化报名行里的选手卡（老数据没有 card 字段） */
function card_of($reg) {
    $c = (isset($reg['card']) && is_array($reg['card'])) ? $reg['card'] : [];
    $d = card_default();
    foreach ($d as $k => $v) if (array_key_exists($k, $c)) $d[$k] = $c[$k];
    $d['photo']  = (string)$d['photo'];
    $d['age']    = (string)$d['age'];
    $d['best']   = (string)$d['best'];
    $d['motto']  = (string)$d['motto'];
    $d['reason'] = (string)$d['reason'];
    $d['at']     = (string)$d['at'];
    $d['atBy']   = (string)$d['atBy'];
    $d['status'] = in_array($d['status'], ['pending', 'approved', 'rejected'], true) ? (string)$d['status'] : '';
    return $d;
}

/** 是否填了实质内容（全空视为未提交） */
function card_has_content($c) {
    return ($c['photo'] !== '' || $c['age'] !== '' || $c['best'] !== '' || $c['motto'] !== '');
}

/** 公开视图：只输出已通过审核、且报名有效的卡 */
function card_public($uid, $reg, $umap) {
    $c = card_of($reg);
    if ($c['status'] !== 'approved' || !card_has_content($c)) return null;
    $u = isset($umap[(int)$uid]) ? $umap[(int)$uid] : null;
    return [
        'uid'       => (int)$uid,
        'nick'      => $u ? display_name($u) : ('选手#' . $uid),
        'battletag' => (string)($reg['battletag'] ?? ''),
        'team'      => strtoupper(trim((string)($reg['team'] ?? ''))),
        'photo'     => $c['photo'],
        'age'       => $c['age'],
        'best'      => $c['best'],
        'motto'     => $c['motto'],
        'at'        => $c['at'],          // 提交 / 审核时间：前端用它做图片 URL 版本号，避免缓存旧图
    ];
}

/**
 * 选手介绍卡的「展示范围」：返回有资格展示的 uid 列表；null = 不限制（全部）。
 *   · final8 / final4 + 淘汰赛（单败 / 双败 / 分组）：取「八强 / 四强那一轮」的参赛选手，
 *     即已晋级到该阶段的选手；对阵还没生成到那一轮时返回空数组（暂时无人展示），
 *     后台可随时切回「全部」。
 *   · final8 / final4 + 战队全交叉净胜赛（没有轮次概念）：按当前净胜榜取前 8 / 前 4
 *     （净胜相同再看胜场，再相同按 uid，保证稳定）。
 */
function card_scope_uids($ev, $players, $m) {
    $scope = (string)($ev['cardScope'] ?? 'all');
    if ($scope !== 'final8' && $scope !== 'final4') return null;
    $want = ($scope === 'final8') ? 8 : 4;
    $fmt  = (string)($ev['format'] ?? 'single');

    if ($fmt === 'vsroll') {
        $vs  = vsroll_view($ev, $players, $m);
        $all = array_merge($vs['teams'][0]['members'], $vs['teams'][1]['members']);
        /* 一场都还没打时净胜榜没有意义（会变成按 uid 随便砍一半）→ 先按「不限制」展示全部，
           等出现赛果后自动收敛为前 8 / 前 4 */
        $played = 0;
        foreach ($all as $p) $played += (int)$p['played'];
        if ($played === 0) return null;
        usort($all, function ($p, $q) {
            if ($p['net'] !== $q['net']) return $q['net'] - $p['net'];
            if ($p['w'] !== $q['w'])     return $q['w'] - $p['w'];
            return (int)$p['uid'] - (int)$q['uid'];
        });
        $out = [];
        foreach (array_slice($all, 0, $want) as $p) $out[] = (int)$p['uid'];
        return $out;
    }

    $rounds = (int)($m['meta']['rounds'] ?? 0);
    if ($rounds <= 0) return [];
    /* 该轮人数 = 2^(rounds - round + 1) → 反推「八强 / 四强那一轮」的轮次号 */
    $round = $rounds - (int)round(log($want, 2)) + 1;
    if ($round < 1) return [];
    $ids = [];
    foreach ((array)($m['list'] ?? []) as $x) {
        if ((int)$x['round'] !== $round) continue;
        foreach (['playerA', 'playerB'] as $k) {
            if ($x[$k] !== null) $ids[(int)$x[$k]] = true;
        }
    }
    return array_keys($ids);
}

function build_public_matches($m, $umap, $players, $viewerUid = null, $ev = null) {
    $out = [];
    foreach ($m['list'] as $x) {
        $ra = $x['reportA']; $rb = $x['reportB'];
        $row = [
            'id' => (int)$x['id'],
            'round' => (int)$x['round'],
            'pos' => (int)$x['pos'],
            'pool' => isset($x['pool']) && $x['pool'] !== '' ? $x['pool'] : '',
            'pr' => isset($x['pr']) ? (int)$x['pr'] : 0,
            'sec' => isset($x['sec']) ? $x['sec'] : '',
            'bo' => $ev ? match_row_bo($x, $ev) : null,
            'label' => (isset($x['label']) && $x['label'] !== '') ? $x['label'] : round_label((int)$x['round'], (int)$m['meta']['rounds']),
            'bestOf' => $ev ? match_row_bo($x, $ev) : null,
            'firstTo' => $ev ? match_row_first_to($x, $ev) : null,
            'classCount' => $ev ? match_row_class_count($x, $ev) : null,
            'ban' => $ev ? build_ban_view($x, $ev, $viewerUid) : null,
            'status' => $x['status'],
            'statusText' => match_status_text($x),
            'winner' => $x['winner'],
            'scoreA' => $x['scoreA'],
            'scoreB' => $x['scoreB'],
            'decided' => $x['decided'],
            'note' => $x['note'],
            'playerA' => null, 'playerB' => null,
            'reportedA' => !empty($ra),
            'reportedB' => !empty($rb),
            'mine' => false,
            'reports' => null,
        ];
        foreach (['A' => 'playerA', 'B' => 'playerB'] as $slot => $key) {
            $uid = $x[$key];
            if ($uid !== null) {
                $reg = null;
                foreach ($players['list'] as $rp) { if ((int)$rp['uid'] === (int)$uid) { $reg = $rp; break; } }
                $row[$key] = public_player($uid, $reg, $umap);
            }
        }
        // 我的比赛：双方为本人时返回完整上报细节（含截图/备注/争议原因）
        $isViewer = $viewerUid !== null &&
            (($x['playerA'] !== null && (int)$x['playerA'] === (int)$viewerUid) ||
             ($x['playerB'] !== null && (int)$x['playerB'] === (int)$viewerUid));
        if ($isViewer) {
            $row['mine'] = true;
            $row['mySlot'] = ($x['playerA'] !== null && (int)$x['playerA'] === (int)$viewerUid) ? 'A' : 'B';
            $row['reports'] = [
                'A' => $ra ? ['uid' => $x['playerA'], 'wins' => $ra['wins'], 'opp' => $ra['opp'], 'note' => $ra['note'], 'shots' => $ra['shots'], 'time' => $ra['time']] : null,
                'B' => $rb ? ['uid' => $x['playerB'], 'wins' => $rb['wins'], 'opp' => $rb['opp'], 'note' => $rb['note'], 'shots' => $rb['shots'], 'time' => $rb['time']] : null,
            ];
        }
        $out[] = $row;
    }
    return $out;
}

function build_admin_matches($m, $umap, $players, $ev = null) {
    $out = [];
    foreach ($m['list'] as $x) {
        $ra = $x['reportA']; $rb = $x['reportB'];
        $row = [
            'id' => (int)$x['id'], 'round' => (int)$x['round'], 'pos' => (int)$x['pos'],
            'pool' => isset($x['pool']) && $x['pool'] !== '' ? $x['pool'] : '',
            'pr' => isset($x['pr']) ? (int)$x['pr'] : 0,
            'sec' => isset($x['sec']) ? $x['sec'] : '',
            'bo' => $ev ? match_row_bo($x, $ev) : null,
            'label' => (isset($x['label']) && $x['label'] !== '') ? $x['label'] : round_label((int)$x['round'], (int)$m['meta']['rounds']),
            'bestOf' => $ev ? match_row_bo($x, $ev) : null,
            'firstTo' => $ev ? match_row_first_to($x, $ev) : null,
            'classCount' => $ev ? match_row_class_count($x, $ev) : null,
            'ban' => $ev ? build_admin_ban_view($x, $ev) : null,
            'status' => $x['status'], 'statusText' => match_status_text($x),
            'winner' => $x['winner'], 'scoreA' => $x['scoreA'], 'scoreB' => $x['scoreB'],
            'decided' => $x['decided'], 'note' => $x['note'],
            'time' => $x['time'], 'updated' => $x['updated'],
            'adminLog' => is_array($x['admin']) ? $x['admin'] : [],
            'playerA' => null, 'playerB' => null,
            'reports' => [
                'A' => $ra ? ['uid' => $x['playerA'], 'wins' => $ra['wins'], 'opp' => $ra['opp'], 'note' => $ra['note'], 'shots' => $ra['shots'], 'time' => $ra['time']] : null,
                'B' => $rb ? ['uid' => $x['playerB'], 'wins' => $rb['wins'], 'opp' => $rb['opp'], 'note' => $rb['note'], 'shots' => $rb['shots'], 'time' => $rb['time']] : null,
            ],
        ];
        foreach (['A' => 'playerA', 'B' => 'playerB'] as $slot => $key) {
            $uid = $x[$key];
            if ($uid !== null) {
                $reg = null;
                foreach ($players['list'] as $rp) { if ((int)$rp['uid'] === (int)$uid) { $reg = $rp; break; } }
                $row[$key] = public_player($uid, $reg, $umap);
            }
        }
        $out[] = $row;
    }
    return $out;
}

/* ================= 赛果总结 / 战报 ================= */

/**
 * 汇总一场赛事的赛果，并生成一份可直接发布的 Markdown 战报。
 * 三种赛制（单败 / 双败 / 分组双败）通用：只依赖 matches 的 round / pr / label / winner / score 字段，
 * 因此分组赛的小组赛、决赛日与双败的胜者组 / 败者组 / 决胜局都能被正确统计。
 */
function build_event_summary($ev, $players, $m) {
    $users = load_users();
    $umap  = users_map($users);
    $ms    = is_array($m['list']) ? $m['list'] : [];

    /* ---------- 选手名册（昵称 + 战网 ID） ---------- */
    $pinfo = [];
    foreach ($players['list'] as $r) {
        $uid = (int)$r['uid'];
        $u   = isset($umap[$uid]) ? $umap[$uid] : null;
        $pinfo[$uid] = [
            'uid'       => $uid,
            'nick'      => $u ? display_name($u) : ('选手#' . $uid),
            'battletag' => isset($r['battletag']) ? (string)$r['battletag'] : '',
        ];
    }
    $seen = function ($uid) use (&$pinfo) {
        $uid = (int)$uid;
        if ($uid <= 0) return;
        if (!isset($pinfo[$uid])) $pinfo[$uid] = ['uid' => $uid, 'nick' => '选手#' . $uid, 'battletag' => ''];
    };
    $nick = function ($uid) use (&$pinfo) {
        $uid = (int)$uid;
        if ($uid <= 0) return '待定';
        return isset($pinfo[$uid]) ? $pinfo[$uid]['nick'] : ('选手#' . $uid);
    };

    /* ---------- 报名与场次统计 ---------- */
    $approved = 0; $pendPlayer = 0; $rejected = 0;
    foreach ($players['list'] as $r) {
        if ($r['status'] === 'approved') $approved++;
        elseif ($r['status'] === 'rejected') $rejected++;
        else $pendPlayer++;
    }

    $rec = [];
    foreach ($pinfo as $uid => $p) {
        $rec[$uid] = ['uid' => $uid, 'w' => 0, 'l' => 0, 'gw' => 0, 'gl' => 0, 'bye' => 0, 'last' => 0];
    }
    $touch = function ($uid) use (&$rec, $seen) {
        $uid = (int)$uid;
        if ($uid <= 0) return;
        $seen($uid);
        if (!isset($rec[$uid])) $rec[$uid] = ['uid' => $uid, 'w' => 0, 'l' => 0, 'gw' => 0, 'gl' => 0, 'bye' => 0, 'last' => 0];
    };

    $st = ['matches' => count($ms), 'done' => 0, 'pending' => 0, 'disputed' => 0, 'bye' => 0, 'half' => 0];
    $disputedRows = [];
    $final = null;

    foreach ($ms as $x) {
        $a = $x['playerA'] !== null ? (int)$x['playerA'] : null;
        $b = $x['playerB'] !== null ? (int)$x['playerB'] : null;
        $touch($a); $touch($b);
        $sa = $x['scoreA'] !== null ? (int)$x['scoreA'] : null;
        $sb = $x['scoreB'] !== null ? (int)$x['scoreB'] : null;

        if ($x['status'] === 'bye') {
            $st['bye']++; $st['done']++;
            if ($a !== null) $rec[$a]['bye']++;
            continue;
        }
        if ($x['status'] === 'disputed') {
            $st['disputed']++;
            $disputedRows[] = [
                'id' => (int)$x['id'], 'label' => summary_match_label($x, $m),
                'a' => $nick($a), 'b' => $nick($b),
                'scoreA' => $sa, 'scoreB' => $sb,
            ];
            continue;
        }
        if ($x['status'] !== 'confirmed' || $a === null || $b === null || $x['winner'] === null) {
            $st['pending']++;
            if (!empty($x['reportA']) || !empty($x['reportB'])) $st['half']++;
            continue;
        }

        $st['done']++;
        $w = (int)$x['winner'];
        $win = ($w === $a) ? $a : $b;
        $los = ($w === $a) ? $b : $a;
        $rec[$win]['w']++; $rec[$los]['l']++;
        if ($sa !== null && $sb !== null) {
            $rec[$a]['gw'] += $sa; $rec[$a]['gl'] += $sb;
            $rec[$b]['gw'] += $sb; $rec[$b]['gl'] += $sa;
        }
        $rec[$a]['last'] = max($rec[$a]['last'], (int)$x['round']);
        $rec[$b]['last'] = max($rec[$b]['last'], (int)$x['round']);
    }

    /* ---------- 战队全交叉净胜赛：队伍净胜榜 + 对阵矩阵 + 结算表 ---------- */
    $vsRank = vsroll_is($ev) ? vsroll_view($ev, $players, $m) : null;
    $payout = $vsRank ? vs_payout_view($ev, $players, $m, $vsRank) : null;

    /* ---------- 阶段 / 轮次概况 ---------- */
    /* 轮次时间顺序键：分段赛制（八强前单败轮次被重编为 101+，八强双败轮次为 1..N）时，
       100 系列在前、普通轮次在后（101..104 → 1..8）；普通赛事退化为数值排序 */
    $mixedRounds = false; $hasPre100 = false; $hasPlain = false;
    foreach ($ms as $x) {
        $rr = (int)$x['round'];
        if ($rr >= 100) $hasPre100 = true; else $hasPlain = true;
        if ($hasPre100 && $hasPlain) { $mixedRounds = true; break; }
    }
    $roundSeq = function ($r) use ($mixedRounds) {
        $r = (int)$r;
        return ($mixedRounds && $r < 100) ? (1000 + $r) : $r;
    };
    $byRound = [];
    foreach ($ms as $x) $byRound[(int)$x['round']][] = $x;
    ksort($byRound);
    $phases = [];
    foreach ($byRound as $r => $rows) {
        $label = '';
        foreach ($rows as $row) { if (!empty($row['label'])) { $label = $row['label']; break; } }
        if ($label === '') $label = round_label($r, (int)($m['meta']['rounds'] ?? 0));
        $done = 0;
        foreach ($rows as $row) { if (in_array($row['status'], ['confirmed', 'bye'], true)) $done++; }
        $phases[] = ['round' => (int)$r, 'label' => $label, 'total' => count($rows), 'done' => $done];
    }
    usort($phases, function ($x, $y) use ($roundSeq) {
        return $roundSeq($x['round']) - $roundSeq($y['round']);
    });

    /* ---------- 最终名次 ---------- */
    /* 决赛轮 = 时间顺序上最后一轮（分组赛含决赛日）；若已追加「决胜局」（轮次超出计划）则取实际最后一轮。
       注意用 $roundSeq 而不是轮次号数值大小：分段赛制中前段单败被重编为 101+，数值上大于双败段的 1..N */
    $planRounds = (int)($m['meta']['rounds'] ?? 0);
    $finalSeq   = $roundSeq($planRounds);
    foreach ($ms as $x) { $finalSeq = max($finalSeq, $roundSeq($x['round'])); }
    $finalRound = null;
    foreach ($ms as $x) {
        if ($roundSeq($x['round']) === $finalSeq) { $finalRound = (int)$x['round']; break; }
    }
    if ($finalRound === null) $finalRound = $planRounds;   // 尚无任何场次：按计划轮次兜底

    /* 决赛 = 决赛轮中已确认的那一场（同轮取 pr 更大者，用于双败「决胜局」Bracket Reset） */
    $final = null;
    foreach ($ms as $x) {
        if ((int)$x['round'] !== $finalRound) continue;
        if ($x['status'] !== 'confirmed' || $x['playerA'] === null || $x['playerB'] === null || $x['winner'] === null) continue;
        if ($final === null) { $final = $x; continue; }
        $pa = (int)($x['pr'] ?? 0); $pf = (int)($final['pr'] ?? 0);
        if ($pa > $pf || ($pa === $pf && (int)$x['id'] > (int)$final['id'])) $final = $x;
    }
    /* 决赛轮是否已全部结束：尚未生成决赛轮场次（单淘后续轮次）时一律视为未结束 */
    $finalRows = [];
    foreach ($ms as $x) { if ((int)$x['round'] === $finalRound) $finalRows[] = $x; }
    $finalDone = (bool)$finalRows;
    foreach ($finalRows as $x) {
        if (!in_array($x['status'], ['confirmed', 'bye'], true)) { $finalDone = false; break; }
    }

    $championUid = (int)($ev['champion'] ?? 0);
    $runnerUid   = 0;
    $finalScore  = '';
    $finished = ($ev['stage'] === 'finished')
        || ($finalDone && $st['pending'] === 0 && $st['disputed'] === 0 && $st['matches'] > 0)
        || ($championUid > 0 && $st['pending'] === 0 && $st['disputed'] === 0 && $st['matches'] > 0);
    /* 只有赛事结束（或主办方已指定冠军）时才产生最终名次，避免进行中就把某场普通对局当决赛 */
    $crowned = $finished || $championUid > 0;
    /* 战队全交叉净胜赛没有个人冠军：名次由队伍净胜决定，不套用「决赛 / 季军 / 殿军」逻辑 */
    if ($vsRank) $crowned = false;

    if ($crowned && $final) {
        $fa = (int)$final['playerA']; $fb = (int)$final['playerB'];
        if ($championUid === 0) $championUid = (int)$final['winner'];
        if ($championUid === $fa)     $runnerUid = $fb;
        elseif ($championUid === $fb) $runnerUid = $fa;
        $fsa = $final['scoreA']; $fsb = $final['scoreB'];
        if ($fsa !== null && $fsb !== null) {
            $finalScore = ($championUid === $fa) ? ($fsa . ':' . $fsb) : ($fsb . ':' . $fsa);
        }
    }
    /*
     * 季军 / 殿军（第 3、4 名）：按「走到第几轮」排定 —— 最后一场落败的轮次越靠后，名次越高。
     * 只统计「最后一场为失利」（即已出局）的选手，因此不受小组赛 / 败者组累计负场的影响
     * （分组赛中带着 1 负进入决赛日的选手不会被误判为提前出局）。
     * 同一轮出局视为并列（典型：单败的两名半决赛负者 = 并列四强），此时不强行分季军 / 殿军。
     */
    $thirdUid  = 0;
    $fourthUid = 0;
    $semiUids  = [];
    $elimSeq   = [];   // 出局轮次（时间顺序键）：赛事定出冠军后，用于「越晚出局名次越高」的排行
    if ($crowned && $final) {
        /* 按时间（轮次 → 阶段 → 场次）回放，记录每位选手的最后一场及其胜负 */
        $ordered = $ms;
        usort($ordered, function ($x, $y) use ($roundSeq) {
            $rx = $roundSeq($x['round']); $ry = $roundSeq($y['round']);
            if ($rx !== $ry) return $rx - $ry;
            $px = (int)($x['pr'] ?? 0); $py = (int)($y['pr'] ?? 0);
            if ($px !== $py) return $px - $py;
            return (int)$x['id'] - (int)$y['id'];
        });
        $lastM = [];
        foreach ($ordered as $x) {
            if ($x['status'] !== 'confirmed' || $x['winner'] === null) continue;
            if ($x['playerA'] === null || $x['playerB'] === null) continue;
            $a = (int)$x['playerA']; $b = (int)$x['playerB']; $w = (int)$x['winner'];
            $pos = ['round' => (int)$x['round'], 'pr' => (int)($x['pr'] ?? 0), 'id' => (int)$x['id']];
            $lastM[$a] = $pos + ['uid' => $a, 'win' => ($w === $a)];
            $lastM[$b] = $pos + ['uid' => $b, 'win' => ($w === $b)];
        }

        /* 每位已出局选手的「出局轮次」（按时间顺序键），排行用：越晚出局名次越高 */
        foreach ($lastM as $uid => $pos) {
            if ($pos['win']) continue;
            $elimSeq[$uid] = $roundSeq($pos['round']);
        }

        $rest = [];
        foreach ($lastM as $uid => $pos) {
            if ($pos['win']) continue;                                    // 最后一场仍取胜 → 未被淘汰
            if ($uid === $championUid || $uid === $runnerUid) continue;    // 冠军 / 亚军已单独列出
            $rest[] = $pos;
        }
        usort($rest, function ($x, $y) use ($roundSeq) {
            $sx = $roundSeq($x['round']); $sy = $roundSeq($y['round']);
            if ($sx !== $sy) return $sy - $sx;
            if ($x['pr'] !== $y['pr']) return $y['pr'] - $x['pr'];
            return $y['id'] - $x['id'];
        });
        if ($rest) {
            $top = $rest[0];
            $nxt = isset($rest[1]) ? $rest[1] : null;
            if ($nxt !== null && (int)$nxt['round'] === (int)$top['round']) {
                /* 同一轮并列出局 → 按「并列四强」展示 */
                foreach ($rest as $r2) {
                    if ((int)$r2['round'] !== (int)$top['round']) break;
                    $semiUids[] = (int)$r2['uid'];
                }
            } else {
                $thirdUid = (int)$top['uid'];
                if ($nxt !== null) $fourthUid = (int)$nxt['uid'];
            }
        }
    }

    $podium = [
        'champion'   => $championUid ? summary_player_row($championUid, $rec, $pinfo) : null,
        'runner'     => $runnerUid ? summary_player_row($runnerUid, $rec, $pinfo) : null,
        'third'      => $thirdUid ? summary_player_row($thirdUid, $rec, $pinfo) : null,
        'fourth'     => $fourthUid ? summary_player_row($fourthUid, $rec, $pinfo) : null,
        'finalScore' => $finalScore,
        'finalLabel' => $final ? summary_match_label($final, $m) : '',
        'semis'      => array_map(function ($uid) use ($rec, $pinfo) { return summary_player_row($uid, $rec, $pinfo); }, $semiUids),
    ];

    /* ---------- 战绩排行 ---------- */
    $rows = [];
    foreach ($rec as $uid => $r) {
        if ($r['w'] === 0 && $r['l'] === 0 && $r['bye'] === 0) continue;   // 尚未出战
        $rows[] = [
            'uid'  => (int)$uid,
            'nick' => isset($pinfo[$uid]) ? $pinfo[$uid]['nick'] : ('选手#' . $uid),
            'battletag' => isset($pinfo[$uid]) ? $pinfo[$uid]['battletag'] : '',
            'w' => $r['w'], 'l' => $r['l'], 'gw' => $r['gw'], 'gl' => $r['gl'], 'bye' => $r['bye'],
        ];
    }
    usort($rows, function ($x, $y) use ($championUid, $runnerUid, $thirdUid, $fourthUid, $semiUids, $elimSeq) {
        $tier = function ($uid) use ($championUid, $runnerUid, $thirdUid, $fourthUid, $semiUids) {
            if ($uid === $championUid && $championUid) return 0;   // 冠军
            if ($uid === $runnerUid && $runnerUid)     return 1;   // 亚军
            if ($thirdUid && $uid === $thirdUid)       return 2;   // 季军
            if ($fourthUid && $uid === $fourthUid)     return 3;   // 殿军
            if (in_array($uid, $semiUids, true))       return 4;   // 并列四强（单败半决赛负者等）
            return 5;
        };
        $tx = $tier($x['uid']); $ty = $tier($y['uid']);
        if ($tx !== $ty) return $tx - $ty;
        if (!empty($elimSeq)) {
            $ex = isset($elimSeq[$x['uid']]) ? $elimSeq[$x['uid']] : -1;
            $ey = isset($elimSeq[$y['uid']]) ? $elimSeq[$y['uid']] : -1;
            if ($ex !== $ey) return $ey - $ex;                        // 出局轮次越晚名次越高（兼容分段赛制重编轮次）
        }
        if ($x['l'] !== $y['l']) return $x['l'] - $y['l'];            // 负场少者靠前
        if ($x['w'] !== $y['w']) return $y['w'] - $x['w'];            // 胜场多者靠前
        $dx = $x['gw'] - $x['gl']; $dy = $y['gw'] - $y['gl'];
        if ($dx !== $dy) return $dy - $dx;                            // 净小分
        return $x['uid'] - $y['uid'];
    });
    foreach ($rows as $i => $r) { $rows[$i]['rank'] = $i + 1; }

    /* ---------- 焦点场次（1 局之差或打满）+ 最大分差 ---------- */
    $tight = []; $blow = null;
    foreach ($ms as $x) {
        if ($x['status'] !== 'confirmed') continue;
        $sa = $x['scoreA']; $sb = $x['scoreB'];
        if ($sa === null || $sb === null) continue;
        $a = (int)$x['playerA']; $b = (int)$x['playerB']; $w = (int)$x['winner'];
        $diff = abs((int)$sa - (int)$sb);
        $item = [
            'id' => (int)$x['id'], 'label' => summary_match_label($x, $m),
            'a' => $nick($a), 'b' => $nick($b),
            'scoreA' => (int)$sa, 'scoreB' => (int)$sb,
            'winnerNick' => $nick($w), 'round' => (int)$x['round'],
        ];
        if ($diff <= 1) $tight[] = $item;
        if ($blow === null || $diff > $blow['diff']) { $item['diff'] = $diff; $blow = $item; }
    }
    usort($tight, function ($p, $q) { return $q['round'] - $p['round']; });
    $tight = array_slice($tight, 0, 6);

    /* ---------- 赛事状态（$finished 已在「最终名次」处按决赛轮判定） ---------- */
    $stageText = $finished ? '赛事已结束'
        : (($ev['stage'] === 'signup') ? '报名阶段' : ('进行中 · 第 ' . max(1, (int)$ev['round']) . ' 轮'));

    $sum = [
        'sumVer'      => '20261028a',   // 赛果总结逻辑版本号（远程验证部署用，可随时删除）
        'finished'    => $finished,
        'stageText'   => $stageText,
        'generatedAt' => substr(now_str(), 0, 16),
        'event'       => [
            'name' => $ev['name'], 'subtitle' => $ev['subtitle'], 'organizer' => $ev['organizer'],
            'format' => $ev['format'], 'formatName' => summary_format_name($ev['format']),
            'bestOfText' => best_of_text($ev),
        ],
        'stats' => [
            'players' => count($players['list']), 'approved' => $approved,
            'pendingPlayers' => $pendPlayer, 'rejected' => $rejected,
            'matches' => $st['matches'], 'done' => $st['done'], 'pending' => $st['pending'],
            'disputed' => $st['disputed'], 'bye' => $st['bye'], 'half' => $st['half'],
        ],
        'podium' => $podium,
        'phases' => $phases,
        'vsRank' => $vsRank,
        'payout' => $payout,
        'standings' => $rows,
        'highlights' => $tight,
        'disputedRows' => array_slice($disputedRows, 0, 10),
    ];
    $sum['report'] = summary_report_md($ev, $sum, $blow);
    return $sum;
}

/** 场次标题：优先用引擎写入的 label（如「A组小组决赛」「总决赛」），否则按轮次推导 */
function summary_match_label($x, $m) {
    if (!empty($x['label'])) return (string)$x['label'];
    $pool = isset($x['pool']) ? (string)$x['pool'] : '';
    $pre = ($pool === 'W') ? '胜者组 ' : (($pool === 'L') ? '败者组 ' : '');
    return $pre . round_label((int)$x['round'], (int)($m['meta']['rounds'] ?? 0));
}

function summary_format_name($fmt) {
    if ($fmt === 'double') return '双败淘汰';
    if ($fmt === 'grouped') return '分组双败';
    if ($fmt === 'roundtable') return '圆桌赛制（分桌双败 → 出线赛段单败）';
    if ($fmt === 'mixed') return '分段赛制（前段单败 → 指定人数起双败）';
    if ($fmt === 'vsroll') return '战队全交叉净胜赛';
    if ($fmt === 'kof') return 'KOF 擂台';
    return '单败淘汰';
}

/** 排行榜单行：昵称 + 战网 + 胜负 + 小分 */
function summary_player_row($uid, $rec, $pinfo) {
    $uid = (int)$uid;
    $r = isset($rec[$uid]) ? $rec[$uid] : ['w' => 0, 'l' => 0, 'gw' => 0, 'gl' => 0, 'bye' => 0];
    return [
        'uid' => $uid,
        'nick' => isset($pinfo[$uid]) ? $pinfo[$uid]['nick'] : ('选手#' . $uid),
        'battletag' => isset($pinfo[$uid]) ? $pinfo[$uid]['battletag'] : '',
        'w' => $r['w'], 'l' => $r['l'], 'gw' => $r['gw'], 'gl' => $r['gl'], 'bye' => $r['bye'],
        'record' => $r['w'] . '胜' . $r['l'] . '负',
    ];
}

/** 把汇总数据拼成一份可直接复制发布的 Markdown 战报 */
function summary_report_md($ev, $sum, $blow) {
    $L = [];
    $L[] = '# ' . $ev['name'] . ' · 赛果总结';
    $L[] = '';
    $L[] = '> ' . $sum['stageText'] . ' · 数据截至 ' . $sum['generatedAt'];
    $L[] = '';
    $meta = [];
    if (!empty($sum['event']['subtitle'])) $meta[] = '- 赛事：' . $sum['event']['subtitle'];
    if (!empty($sum['event']['organizer'])) $meta[] = '- 主办方：' . $sum['event']['organizer'];
    $meta[] = '- 赛制：' . $sum['event']['formatName'] . ' · ' . $sum['event']['bestOfText'];
    $meta[] = '- 规模：报名 ' . $sum['stats']['players'] . ' 人，已确认 ' . $sum['stats']['approved'] . ' 人';
    $L = array_merge($L, $meta);
    $L[] = '';

    /* 最终名次 */
    $L[] = '## 🏆 最终名次';
    $L[] = '';
    $pod = $sum['podium'];
    if (!empty($pod['champion'])) {
        $c = $pod['champion'];
        $L[] = '- **冠军**：' . $c['nick'] . ($c['battletag'] ? '（' . $c['battletag'] . '）' : '')
            . ' · 战绩 ' . $c['record']
            . ($pod['finalScore'] ? ' · ' . (!empty($pod['finalLabel']) ? $pod['finalLabel'] : '决赛') . ' ' . $pod['finalScore'] : '');
    }
    if (!empty($pod['runner'])) {
        $r = $pod['runner'];
        $L[] = '- **亚军**：' . $r['nick'] . ($r['battletag'] ? '（' . $r['battletag'] . '）' : '') . ' · 战绩 ' . $r['record'];
    }
    if (!empty($pod['third'])) {
        $t = $pod['third'];
        $L[] = '- **季军**：' . $t['nick'] . ($t['battletag'] ? '（' . $t['battletag'] . '）' : '') . ' · 战绩 ' . $t['record'];
    }
    if (!empty($pod['fourth'])) {
        $f = $pod['fourth'];
        $L[] = '- **殿军**：' . $f['nick'] . ($f['battletag'] ? '（' . $f['battletag'] . '）' : '') . ' · 战绩 ' . $f['record'];
    }
    if (!empty($pod['semis'])) {
        $names = [];
        foreach ($pod['semis'] as $s) $names[] = $s['nick'] . ($s['battletag'] ? '（' . $s['battletag'] . '）' : '');
        $L[] = '- **四强**：' . implode('、', $names);
    }
    if (empty($pod['champion']) && empty($pod['runner'])) {
        $L[] = '- ' . ($sum['stats']['matches'] > 0 ? '尚未产生冠军（赛事进行中）。' : '赛事尚未开赛，暂无成绩数据。');
    }
    $L[] = '';

    /* 数据概览 */
    $s = $sum['stats'];
    $L[] = '## 📊 数据概览';
    $L[] = '';
    $L[] = '- 总场次 **' . $s['matches'] . '** 场：已完赛 ' . $s['done'] . ' 场 · 待进行 ' . $s['pending']
        . ' 场 · 争议 ' . $s['disputed'] . ' 场 · 轮空 ' . $s['bye'] . ' 次';
    if ($s['half'] > 0) $L[] = '- 其中 ' . $s['half'] . ' 场已有选手上报，正等待对手确认。';
    $L[] = '';

    /* 阶段概况 */
    if (!empty($sum['phases'])) {
        $L[] = '## 📅 阶段概况';
        $L[] = '';
        $L[] = '| 阶段 | 场次 | 已完成 |';
        $L[] = '| --- | --- | --- |';
        foreach ($sum['phases'] as $p) {
            $L[] = '| ' . $p['label'] . ' | ' . $p['total'] . ' | ' . $p['done'] . ' |';
        }
        $L[] = '';
    }

    /* 战绩排行 */
    if (!empty($sum['standings'])) {
        $top = array_slice($sum['standings'], 0, 10);
        $L[] = '## 🎖️ 战绩排行（前 ' . count($top) . '）';
        $L[] = '';
        $L[] = '| 名次 | 选手 | 战网 ID | 胜负 | 小分 |';
        $L[] = '| --- | --- | --- | --- | --- |';
        foreach ($top as $r) {
            $L[] = '| ' . $r['rank'] . ' | ' . $r['nick'] . ' | ' . ($r['battletag'] ?: '—')
                . ' | ' . $r['w'] . '-' . $r['l'] . ' | ' . $r['gw'] . '-' . $r['gl'] . ' |';
        }
        $L[] = '';
    }

    /* 焦点场次 */
    if (!empty($sum['highlights'])) {
        $L[] = '## 🔥 焦点场次';
        $L[] = '';
        foreach ($sum['highlights'] as $h) {
            $L[] = '- ' . $h['label'] . '：' . $h['a'] . ' ' . $h['scoreA'] . ':' . $h['scoreB'] . ' '
                . $h['b'] . '（' . $h['winnerNick'] . ' 获胜）';
        }
        $L[] = '';
    }
    if ($blow) {
        $L[] = '> 最大分差：' . $blow['label'] . ' ' . $blow['a'] . ' ' . $blow['scoreA'] . ':' . $blow['scoreB']
            . ' ' . $blow['b'] . '（净 ' . $blow['diff'] . ' 局）';
        $L[] = '';
    }

    /* 争议场次 */
    if (!empty($sum['disputedRows'])) {
        $L[] = '## ⚠️ 待仲裁场次';
        $L[] = '';
        foreach ($sum['disputedRows'] as $d) {
            $L[] = '- ' . $d['label'] . '：' . $d['a'] . ' vs ' . $d['b']
                . ($d['scoreA'] !== null ? '（上报 ' . $d['scoreA'] . ':' . $d['scoreB'] . '）' : '');
        }
        $L[] = '';
    }

    $L[] = '---';
    $L[] = '';
    $L[] = '本文由赛事中心自动生成，可通过主办方后台「赛果总结」随时刷新与导出。';
    return implode("\n", $L);
}

/* ================= 账号自助合并（选手操作：把「另一个账号」并入当前登录账号） ================= */

/** 账号关键字归一化：全角＃→#、去掉所有空白、转小写（容错玩家手输格式） */
function norm_account_key($s) {
    $s = str_replace(['＃', '﹟'], '#', (string)$s);
    $s = preg_replace('/[\s　]+/u', '', $s);
    return function_exists('mb_strtolower') ? mb_strtolower($s) : strtolower($s);
}

/** 按「用户名 / 昵称 / 战网 ID」查找账号（可能命中多个，返回数组，供上层判断歧义） */
function find_users_flexible($users, $key) {
    $k = norm_account_key($key);
    if ($k === '') return [];
    $hit = [];
    foreach ($users['users'] as $u) {
        if (norm_account_key($u['u'] ?? '') === $k) $hit[(int)$u['id']] = $u;
    }
    foreach ($users['users'] as $u) {
        if (!empty($u['nick']) && norm_account_key($u['nick']) === $k) $hit[(int)$u['id']] = $u;
    }
    $reg = load_reg();
    foreach (($reg['list'] ?? []) as $r) {
        $pl = json_read($GLOBALS['eventsDir'] . '/' . $r['slug'] . '/players.json', null);
        if (!is_array($pl)) continue;
        foreach (($pl['list'] ?? []) as $row) {
            $bt = (string)($row['battletag'] ?? '');
            if ($bt === '' || norm_account_key($bt) !== $k) continue;
            foreach ($users['users'] as $u) if ((int)$u['id'] === (int)$row['uid']) $hit[(int)$u['id']] = $u;
        }
    }
    return array_values($hit);
}

/**
 * 把 fromUid 合并进 toUid：报名 / 对阵 / 胜者 / 上报 / 免登录令牌 / 在线会话 全部改挂，
 * 微信绑定与管理员权限并入保留账号，源账号改名并禁用登录（保留记录备查）。
 * 返回统计信息；失败时 err() 直接响应。
 */
function account_merge_into($fromUid, $toUid) {
    $fromUid = (int)$fromUid;
    $toUid   = (int)$toUid;
    if ($fromUid <= 0 || $toUid <= 0 || $fromUid === $toUid) err('账号参数不正确');
    $users = load_users();
    $fi = -1; $ti = -1;
    foreach ($users['users'] as $i => $u) {
        if ((int)$u['id'] === $fromUid) $fi = $i;
        if ((int)$u['id'] === $toUid)   $ti = $i;
    }
    if ($fi < 0 || $ti < 0) err('找不到账号');
    if (!empty($users['users'][$fi]['mergedInto'])) err('该账号已经合并过了，请直接用主账号登录');
    if (!empty($users['users'][$ti]['mergedInto'])) err('当前登录的不是主账号，请先登录主账号再合并');
    if (!empty($users['users'][$fi]['adm'])) err('该账号是主办方账号，无法自助合并，请联系主办方');

    $st = ['regs' => 0, 'dropped' => 0, 'matches' => 0, 'tokens' => 0, 'sessions' => 0, 'conflict' => [], 'events' => []];
    $rank  = ['main' => 2, 'sub' => 1, 'out' => 0];
    $srank = ['approved' => 3, 'pending' => 2, 'rejected' => 1];

    /* 1) 各赛事的报名与对阵 */
    $reg = load_reg();
    foreach (($reg['list'] ?? []) as $r) {
        $slug = (string)$r['slug'];
        select_event($slug);
        $touched = false;

        $pl = load_players();
        $fi2 = -1; $ti2 = -1;
        foreach ($pl['list'] as $i => $row) {
            if ((int)$row['uid'] === $fromUid) $fi2 = $i;
            if ((int)$row['uid'] === $toUid)   $ti2 = $i;
        }
        if ($fi2 >= 0) {
            if ($ti2 >= 0 && $ti2 !== $fi2) {
                $a = $rank[slot_of($pl['list'][$fi2])] * 10 + (isset($srank[$pl['list'][$fi2]['status'] ?? '']) ? $srank[$pl['list'][$fi2]['status']] : 0);
                $b = $rank[slot_of($pl['list'][$ti2])] * 10 + (isset($srank[$pl['list'][$ti2]['status'] ?? '']) ? $srank[$pl['list'][$ti2]['status']] : 0);
                $keepIdx = ($a > $b) ? $fi2 : $ti2;
                $dropIdx = ($a > $b) ? $ti2 : $fi2;
                $pl['list'][$keepIdx]['uid'] = $toUid;
                $pl['list'][$keepIdx]['mergedFrom'] = $fromUid;
                array_splice($pl['list'], $dropIdx, 1);
                $st['dropped']++;
            } else {
                $pl['list'][$fi2]['uid'] = $toUid;
                $pl['list'][$fi2]['mergedFrom'] = $fromUid;
                $st['regs']++;
            }
            json_write($GLOBALS['playersFile'], $pl);
            $touched = true;
        }

        $m = load_matches();
        $mch = 0;
        foreach ($m['list'] as $i => $x) {
            $hit = ((int)($x['playerA'] ?? 0) === $fromUid) || ((int)($x['playerB'] ?? 0) === $fromUid) ||
                   ((int)($x['winner'] ?? 0) === $fromUid) ||
                   (isset($x['reportA']['uid']) && (int)$x['reportA']['uid'] === $fromUid) ||
                   (isset($x['reportB']['uid']) && (int)$x['reportB']['uid'] === $fromUid);
            if (!$hit) continue;
            $na = ((int)($x['playerA'] ?? 0) === $fromUid) ? $toUid : $x['playerA'];
            $nb = ((int)($x['playerB'] ?? 0) === $fromUid) ? $toUid : $x['playerB'];
            if ($na !== null && $nb !== null && (int)$na === (int)$nb) {   // 合并后会自己打自己
                $st['conflict'][] = $slug . ' M' . (int)$x['id'];
                if (!is_array($m['list'][$i]['admin'])) $m['list'][$i]['admin'] = [];
                $m['list'][$i]['admin'][] = ['time' => now_str(), 'act' => 'merge_warn',
                    'text' => '账号合并提示：本场双方为同一人（uid ' . $toUid . '），需主办方人工处理'];
                $mch++;
                continue;
            }
            $m['list'][$i]['playerA'] = $na;
            $m['list'][$i]['playerB'] = $nb;
            if ((int)($x['winner'] ?? 0) === $fromUid) $m['list'][$i]['winner'] = $toUid;
            if (isset($x['reportA']['uid']) && (int)$x['reportA']['uid'] === $fromUid) $m['list'][$i]['reportA']['uid'] = $toUid;
            if (isset($x['reportB']['uid']) && (int)$x['reportB']['uid'] === $fromUid) $m['list'][$i]['reportB']['uid'] = $toUid;
            $m['list'][$i]['updated'] = now_str();
            $mch++;
        }
        if ($mch) {
            if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查写权限', 500);
            $st['matches'] += $mch;
            $touched = true;
        }
        if ($touched) $st['events'][] = $slug;
    }

    /* 2) 30 天免登录令牌 + 在线会话改挂（玩家无需重新登录） */
    $keep = json_read($GLOBALS['keepFile'], ['list' => []]);
    foreach (($keep['list'] ?? []) as $k => $v) {
        if ((int)($v['uid'] ?? 0) === $fromUid) { $keep['list'][$k]['uid'] = $toUid; $st['tokens']++; }
    }
    if ($st['tokens']) json_write($GLOBALS['keepFile'], $keep);
    $sdir = __DIR__ . '/../data/session';
    if (is_dir($sdir)) {
        foreach (glob($sdir . '/*') as $sf) {
            if (!is_file($sf)) continue;
            $txt = @file_get_contents($sf);
            if ($txt === false || $txt === '') continue;
            if (strpos($txt, 'uid|i:' . $fromUid . ';') === false) continue;
            @file_put_contents($sf, str_replace('uid|i:' . $fromUid . ';', 'uid|i:' . $toUid . ';', $txt), LOCK_EX);
            $st['sessions']++;
        }
    }

    /* 3) 账号本体：资料并入保留账号，源账号锁定 */
    $fu = $users['users'][$fi];
    $tu = $users['users'][$ti];
    if (!empty($fu['wxid']) && empty($tu['wxid'])) {
        foreach (['wxid', 'wxu', 'wxnick', 'wxt'] as $k) if (isset($fu[$k])) $tu[$k] = $fu[$k];
        $st['wxMoved'] = true;
    } elseif (!empty($fu['wxid']) && !empty($tu['wxid'])) {
        $st['wxBoth'] = true;
    }
    if (!empty($fu['adm'])) $tu['adm'] = 1;
    if (!empty($fu['contact']) && empty($tu['contact'])) $tu['contact'] = $fu['contact'];
    if (!empty($fu['reg']) && (empty($tu['reg']) || strcmp($fu['reg'], $tu['reg']) < 0)) $tu['reg'] = $fu['reg'];
    $users['users'][$ti] = $tu;
    $users['users'][$fi]['u'] = (string)$fu['u'] . '_merged' . $toUid;
    $users['users'][$fi]['p'] = password_hash(bin2hex(random_bytes(8)), PASSWORD_BCRYPT);
    foreach (['wxid', 'wxu', 'wxnick'] as $k) unset($users['users'][$fi][$k]);
    $users['users'][$fi]['mergedInto'] = $toUid;
    $users['users'][$fi]['mergedAt'] = now_str();
    if (!json_write($GLOBALS['usersFile'], $users)) err('写入账号数据失败，请检查写权限', 500);
    return $st;
}

/* ================= 路由分发 ================= */

$method = $_SERVER['REQUEST_METHOD'];
$action = isset($_REQUEST['action']) ? trim((string)$_REQUEST['action']) : '';
ensure_dirs();

/* 站点级 action（不隶属于某场比赛）：注册/登录/账号管理/赛事列表/创建赛事/站点收款人/收款码图片 */
$siteActions = ['register', 'login', 'logout', 'profile', 'profile_update', 'profile_card_save', 'profile_media', 'admin_accounts', 'admin_set_admin',
                'event_list', 'event_new', 'event_clone', 'sponsor_media', 'sponsor_gift_media', 'admin_recipient_save', 'account_merge',
                'wx_status', 'wx_pending', 'wx_bind_login', 'wx_register_bind', 'wx_unbind', 'session_info',
                'admin_user_search', 'admin_user_reset_pw', 'admin_user_save', 'audit_list',
                'team_registry_list', 'team_registry_save', 'team_registry_del',
                'my_regs', 'feedback_list', 'feedback_save'];
if (!in_array($action, $siteActions, true) && $action !== '') {
    select_event(req_event_slug());   // 其余全部 action 都需要一场赛事上下文
}

/* ---------- 当前会话信息（公开，极轻量）----------
 * 供前端决定：是否显示「管理后台」入口、底部导航里的「我的」状态。
 * 只有管理员登录后 admin=true；普通用户 / 未登录恒为 false。 */
if ($action === 'session_info' && $method === 'GET') {
    $uid = logged_uid();
    $adm = is_admin();
    $login = null;
    if ($uid) {
        $u = find_user_by_id(load_users(), $uid);
        if ($u) {
            $isAdm = !empty($u['adm']) || $adm;
            $adm = $isAdm;
            $login = ['uid' => (int)$uid, 'nick' => display_name($u), 'admin' => $isAdm];
        }
    }
    ok(['login' => $login, 'admin' => $adm]);
}

/* ================= 网站建议（站点级：公开建议墙 + 主办方回复 / 采纳 / 感谢） =================
 *   GET  ?action=feedback_list                      → 建议列表 + 统计（公开；隐藏的只有主办方看得到）
 *   POST ?action=feedback_save { act:'submit', content, page? }       提交建议（需登录）
 *   POST ?action=feedback_save { act:'del', id }                      删除（主办方删任意条；作者删自己的）
 *   以下仅主办方：
 *   POST ?action=feedback_save { act:'reply',  id, reply, status? }    回复 / 感谢 + 顺带改状态
 *   POST ?action=feedback_save { act:'status', id, status }
 *   POST ?action=feedback_save { act:'hide',   id, hidden }            隐藏不当内容（只有主办方看得到）
 */
if ($action === 'feedback_list' && $method === 'GET') {
    $adm  = is_admin();
    $uid  = (int)logged_uid();
    $umap = users_map(load_users());
    $d    = feedback_load();
    $list = [];
    $stat = ['total' => 0, 'open' => 0, 'doing' => 0, 'done' => 0, 'deny' => 0, 'hidden' => 0];
    foreach ($d['list'] as $r) {
        if (!empty($r['hidden'])) {
            $stat['hidden']++;
            if (!$adm) continue;                       // 被隐藏的建议：普通访客看不到
        }
        $st = (string)($r['status'] ?? 'open');
        $stat['total']++;
        if (isset($stat[$st])) $stat[$st]++;
        $list[] = feedback_public($r, $umap, $adm);
    }
    /* 待处理的排最前（主办方一眼看到要回的），其余按时间倒序 */
    usort($list, function ($a, $b) {
        $pa = ($a['status'] === 'open') ? 0 : 1;
        $pb = ($b['status'] === 'open') ? 0 : 1;
        if ($pa !== $pb) return $pa - $pb;
        return strcmp((string)$b['at'], (string)$a['at']);
    });
    ok(['list' => $list, 'stats' => $stat, 'statusText' => feedback_status_list(),
        'me' => ['login' => $uid > 0, 'uid' => $uid, 'admin' => $adm]]);
}

if ($action === 'feedback_save' && $method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $act = (string)($body['act'] ?? 'submit');

    /* ---------- ① 提交建议（登录用户，带简单的防刷限制） ---------- */
    if ($act === 'submit') {
        $uid     = (int)need_login();
        $content = clean_str($body['content'] ?? '', 600);
        $page    = clean_str($body['page'] ?? '', 40);
        $anon    = !empty($body['anon']) ? 1 : 0;      // 匿名：对外只显示「匿名」，主办方仍能看到是谁提的
        if (mb_strlen($content) < 4) err('请把建议写清楚一点（至少 4 个字）');
        $why   = '';
        $saved = feedback_update(function ($d) use ($uid, $content, $page, $anon, &$why) {
            $now = now_str(); $today = 0; $lastAt = '';
            foreach ($d['list'] as $r) {
                if ((int)($r['uid'] ?? 0) !== $uid) continue;
                $t = (string)($r['at'] ?? '');
                if ($t !== '' && strpos($t, substr($now, 0, 10)) === 0) $today++;
                if ($t > $lastAt) $lastAt = $t;
            }
            if ($lastAt !== '' && (time() - (int)strtotime($lastAt)) < 60) { $why = '刚提交过一条，歇一分钟再来～'; return null; }
            if ($today >= 10) { $why = '今天已经提了 10 条啦，剩下的明天再说吧'; return null; }
            foreach ($d['list'] as $r) {                      // 24 小时内同一个人提完全相同的内容 → 视为重复
                if ((int)($r['uid'] ?? 0) === $uid && (string)($r['content'] ?? '') === $content
                    && (time() - (int)strtotime((string)($r['at'] ?? $now))) < 86400) {
                    $why = '这条建议你已经提过了'; return null;
                }
            }
            $d['seq'] = (int)$d['seq'] + 1;
            $d['list'][] = ['id' => (int)$d['seq'], 'uid' => $uid, 'anon' => $anon, 'content' => $content, 'page' => $page,
                            'at' => $now, 'status' => 'open', 'reply' => '', 'replyAt' => '', 'hidden' => 0];
            return $d;
        });
        if ($why !== '') err($why);
        if (!is_array($saved)) err('保存失败，请检查 data/ 目录写权限', 500);
        ok(['message' => '建议已提交，谢谢！被采纳后站长会在建议墙上回复你']);
    }

    /* ---------- ② 回复 / 采纳 / 隐藏 / 删除 ---------- */
    if (!in_array($act, ['reply', 'status', 'hide', 'del'], true)) err('未知操作');
    $isAdm = is_admin();
    $meUid = (int)logged_uid();
    if (!$isAdm) {
        if ($act !== 'del') err('未登录或权限不足，请先进入管理后台登录', 401);
        if ($meUid <= 0) err('请先登录', 401);
    }
    $id = (int)($body['id'] ?? 0);
    if ($id <= 0) err('参数不完整');
    $all    = feedback_status_list();
    $status = (string)($body['status'] ?? '');
    if ($status !== '' && !isset($all[$status])) err('状态不合法');
    $reply  = clean_str($body['reply'] ?? '', 400);
    if ($act === 'reply'  && $reply === '')  err('请先写回复内容');
    if ($act === 'status' && $status === '') err('请选择状态');

    $found = false; $author = 0; $msg = '已更新'; $deny = false;
    $res = feedback_update(function ($d) use ($id, $act, $status, $reply, $meUid, $isAdm, $body, $all, &$found, &$author, &$msg, &$deny) {
        foreach ($d['list'] as $k => $r) {
            if ((int)($r['id'] ?? 0) !== $id) continue;
            $found  = true;
            $author = (int)($r['uid'] ?? 0);
            if (!$isAdm && $author !== $meUid) { $deny = true; return null; }   // 普通用户只能删自己的
            if ($act === 'del') { array_splice($d['list'], $k, 1); $msg = '已删除这条建议'; return $d; }
            if ($act === 'hide') {
                $d['list'][$k]['hidden'] = !empty($body['hidden']) ? 1 : 0;
                $msg = !empty($body['hidden']) ? '已隐藏（只有主办方看得到）' : '已恢复显示';
                return $d;
            }
            if ($act === 'reply') {
                $d['list'][$k]['reply']   = $reply;
                $d['list'][$k]['replyAt'] = now_str();
                $d['list'][$k]['replyBy'] = $meUid;
                if ($status !== '') $d['list'][$k]['status'] = $status;
                $msg = '回复已发布，建议墙上立刻可见';
                return $d;
            }
            if ($act === 'status') {
                $d['list'][$k]['status'] = $status;
                $msg = '状态已更新为「' . $all[$status] . '」';
                return $d;
            }
        }
        return null;                                        // 找不到这条 → 不写
    });
    if ($deny) err('只能删除自己提的建议', 403);
    if (!is_array($res)) {
        if (!$found) err('找不到这条建议（可能已被删除）', 404);
        err('保存失败，请检查 data/ 目录写权限', 500);
    }
    audit_log('feedback_' . $act, $author, '建议 #' . $id
        . ($reply !== '' ? '：' . $reply : '') . ($status !== '' ? '（' . $all[$status] . '）' : ''));
    $umap = users_map(load_users());
    $one  = null;
    foreach ($res['list'] as $r) if ((int)($r['id'] ?? 0) === $id) $one = feedback_public($r, $umap, $isAdm);
    $stat = ['total' => 0, 'open' => 0, 'doing' => 0, 'done' => 0, 'deny' => 0, 'hidden' => 0];
    foreach ($res['list'] as $r) {
        $st = (string)($r['status'] ?? 'open');
        $stat['total']++;
        if (isset($stat[$st])) $stat[$st]++;
        if (!empty($r['hidden'])) $stat['hidden']++;
    }
    ok(['message' => $msg, 'item' => $one, 'stats' => $stat]);
}

/* ================= 玩家管理（管理员，站点级：账号库所有赛事共用） =================
 * 检索 / 重置密码为 666666 / 编辑资料（用户名与战网 ID 唯一性校验）/ 操作日志
 * 日志：data/audit.json（管理员ID、目标玩家ID、类型、详情、IP、时间）
 */

function load_audit() {
    $d = json_read($GLOBALS['auditFile'], null);
    if (!is_array($d)) $d = [];
    $d['seq'] = (int)($d['seq'] ?? 0);
    if (!isset($d['list']) || !is_array($d['list'])) $d['list'] = [];
    return $d;
}
function save_audit($d) {
    $dir = dirname($GLOBALS['auditFile']);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    return json_write($GLOBALS['auditFile'], $d);
}
/** 记录一条管理操作日志 */
function audit_log($type, $targetUid, $detail = '') {
    $d = load_audit();
    $d['seq']++;
    $d['list'][] = [
        'id'        => $d['seq'],
        'adminUid'  => (int)logged_uid(),
        'type'      => (string)$type,
        'targetUid' => (int)$targetUid,
        'detail'    => (string)$detail,
        'ip'        => (string)($_SERVER['REMOTE_ADDR'] ?? ''),
        'at'        => now_str(),
    ];
    if (count($d['list']) > 2000) $d['list'] = array_slice($d['list'], -2000);
    save_audit($d);
}

/* ================= 网站建议（站点级） =================
 * 数据：data/feedback.json → { seq, list: [ { id, uid, content, page, at, status, reply, replyAt, replyBy, hidden } ] }
 * status：open 待处理 / doing 已排期 / done 已采纳 / deny 暂不采纳
 * 公开可读（隐藏的只有主办方能看到）；提交需登录；回复 / 采纳 / 隐藏 / 删除由主办方操作。 */
function feedback_load() {
    $d = json_read($GLOBALS['feedbackFile'], null);
    if (!is_array($d)) $d = [];
    $d['seq'] = (int)($d['seq'] ?? 0);
    if (!isset($d['list']) || !is_array($d['list'])) $d['list'] = [];
    return $d;
}

/** 加锁「读 → 改 → 写」：多人同时提建议时不会互相覆盖（回调返回数组=保存，返回 null=放弃） */
function feedback_update($fn) {
    $file = $GLOBALS['feedbackFile'];
    $dir  = dirname($file);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $fp = @fopen($file, 'c+');
    if (!$fp) return false;
    $out = false;
    if (flock($fp, LOCK_EX)) {
        rewind($fp);
        $raw = stream_get_contents($fp);
        $d = json_decode((string)$raw, true);
        if (!is_array($d)) $d = [];
        $d['seq'] = (int)($d['seq'] ?? 0);
        if (!isset($d['list']) || !is_array($d['list'])) $d['list'] = [];
        $d = call_user_func($fn, $d);
        if (is_array($d)) {
            ftruncate($fp, 0);
            rewind($fp);
            fwrite($fp, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
            fflush($fp);
            $out = $d;
        }
        flock($fp, LOCK_UN);
    }
    fclose($fp);
    return $out;
}

function feedback_status_list() {
    return ['open' => '待处理', 'doing' => '已排期', 'done' => '已采纳', 'deny' => '暂不采纳'];
}

/** 一条建议 → 前端结构（昵称 / 用户名都跟着账号走，改名后不会显示旧名） */
function feedback_public($r, $umap, $adm) {
    $uid  = (int)($r['uid'] ?? 0);
    $u    = isset($umap[$uid]) ? $umap[$uid] : null;
    $st   = (string)($r['status'] ?? 'open');
    $all  = feedback_status_list();
    $anon = !empty($r['anon']);
    /* 匿名：对外一律显示「匿名选手」；主办方（管理员）仍能看到真实身份，方便回复 / 感谢时对得上人 */
    $nick = $u ? display_name($u) : ('玩家#' . $uid);
    $uname = $u ? (string)($u['u'] ?? '') : '';
    $out = [
        'id'         => (int)($r['id'] ?? 0),
        'anon'       => $anon,
        'nick'       => ($anon && !$adm) ? '匿名选手' : $nick,
        'username'   => ($anon && !$adm) ? '' : $uname,
        'content'    => (string)($r['content'] ?? ''),
        'page'       => (string)($r['page'] ?? ''),
        'at'         => (string)($r['at'] ?? ''),
        'status'     => isset($all[$st]) ? $st : 'open',
        'statusText' => isset($all[$st]) ? $all[$st] : '待处理',
        'reply'      => (string)($r['reply'] ?? ''),
        'replyAt'    => (string)($r['replyAt'] ?? ''),
        'hidden'     => !empty($r['hidden']),
    ];
    if ($adm) { $out['uid'] = $uid; $out['hidden'] = !empty($r['hidden']); }
    return $out;
}

/**
 * 让某账号的所有登录状态失效：清掉长期令牌（keep.json）+ 删除归属它的 session 文件。
 * 返回被清掉的会话数量。
 */
function kill_user_sessions($uid) {
    $uid = (int)$uid;
    if ($uid <= 0) return 0;
    keep_file_update(function ($d) use ($uid) {
        foreach ((array)($d['list'] ?? []) as $tok => $rec) {
            if ((int)($rec['uid'] ?? 0) === $uid) unset($d['list'][$tok]);
        }
        return $d;
    });
    $n = 0;
    $dir = __DIR__ . '/../data/session';
    if (is_dir($dir)) {
        foreach ((array)glob($dir . '/sess_*') as $f) {
            $raw = @file_get_contents($f);
            if ($raw === false || $raw === '') continue;
            if (strpos($raw, 'tu_uid|i:' . $uid . ';') !== false) { @unlink($f); $n++; }
        }
    }
    return $n;
}

/** 账号记录 → 玩家管理行 */
function admin_user_row($u) {
    return [
        'uid'       => (int)$u['id'],
        'username'  => (string)($u['u'] ?? ''),
        'nick'      => display_name($u),
        'battletag' => (string)($u['bt'] ?? ''),
        'server'    => (string)($u['sv'] ?? ''),
        'contact'   => (string)($u['contact'] ?? ''),
        'reg'       => (string)($u['reg'] ?? ''),
        'admin'     => !empty($u['adm']),
        'wx'        => !empty($u['wxid']),
        'mp'        => !empty($u['mpid']),
        'merged'    => !empty($u['mergedInto']),
        'mergedInto' => (int)($u['mergedInto'] ?? 0),      // 被并入哪个账号（0 = 没合并过）
        'mergedAt'   => (string)($u['mergedAt'] ?? ''),
    ];
}

/**
 * 汇总每个 uid 在各赛事的报名信息（尤其是报名时填写的战网 ID）。
 * 很多人账号里并没有登记战网 ID（users.bt 为空），只有在具体赛事报名时才填，
 * 因此按战网 ID 检索、展示都必须把各赛事的 players.json 一起算进来。
 * 返回：uid => [ {slug, event, battletag, server, status, time}, ... ]（按报名时间升序）
 */
function user_event_regs() {
    static $cache = null;
    if ($cache !== null) return $cache;
    $out = [];
    $reg = load_reg();
    foreach ((array)($reg['list'] ?? []) as $r) {
        $slug = (string)($r['slug'] ?? '');
        if ($slug === '') continue;
        $f = $GLOBALS['eventsDir'] . '/' . $slug . '/players.json';
        if (!is_file($f)) continue;
        $pl = json_decode((string)@file_get_contents($f), true);
        if (!is_array($pl) || empty($pl['list'])) continue;
        foreach ($pl['list'] as $p) {
            $uid = (int)($p['uid'] ?? 0);
            $bt  = trim((string)($p['battletag'] ?? ''));
            if ($uid <= 0 || $bt === '') continue;
            $out[$uid][] = [
                'slug'      => $slug,
                'event'     => (string)($r['name'] ?? $slug),
                'battletag' => $bt,
                'server'    => (string)($p['server'] ?? ''),
                'status'    => (string)($p['status'] ?? ''),
                'time'      => (string)($p['time'] ?? ''),
            ];
        }
    }
    foreach ($out as $uid => $rows) {
        usort($rows, function ($a, $b) { return strcmp((string)$a['time'], (string)$b['time']); });
        $out[$uid] = $rows;
    }
    $cache = $out;
    return $out;
}

/** 关键字是否命中（模糊默认、忽略大小写） */
function user_kw_hit($hay, $needle, $exact) {
    $hay = (string)$hay;
    if ($hay === '') return false;
    if ($exact) return $hay === $needle;
    return strpos(mb_strtolower($hay, 'UTF-8'), mb_strtolower($needle, 'UTF-8')) !== false;
}

/* ---------- 玩家检索：按战网 ID / 用户名（默认模糊，忽略大小写） ---------- */
if ($action === 'admin_user_search' && $method === 'GET') {
    need_admin();
    $q    = trim((string)($_GET['q'] ?? ''));
    $mode = ((string)($_GET['mode'] ?? 'like') === 'exact') ? 'exact' : 'like';
    $users = load_users();
    $regs  = user_event_regs();
    $ex    = ($mode === 'exact');
    $list  = [];
    if ($q !== '') {
        foreach ($users['users'] as $u) {
            $uid    = (int)$u['id'];
            $myRegs = isset($regs[$uid]) ? $regs[$uid] : [];
            /* 命中来源：用户名 / 昵称 / 账号登记的战网 ID / 各赛事报名时填写的战网 ID */
            $hit = user_kw_hit((string)($u['u'] ?? ''), $q, $ex)
                || user_kw_hit((string)($u['nick'] ?? ''), $q, $ex)
                || user_kw_hit((string)($u['bt'] ?? ''), $q, $ex);
            if (!$hit) {
                foreach ($myRegs as $rr) {
                    if (user_kw_hit($rr['battletag'], $q, $ex)) { $hit = true; break; }
                }
            }
            if (!$hit) continue;

            $row = admin_user_row($u);
            $row['regs']   = $myRegs;
            /* 被合并掉的旧号：带上「主账号」是谁，避免后台看到两个同名账号不知道用哪个 */
            if ($row['merged']) {
                $tgt = find_user_by_id($users, (int)$row['mergedInto']);
                $row['mergedToName'] = $tgt ? display_name($tgt) : '';
                $row['mergedToUser'] = $tgt ? (string)$tgt['u'] : '';
            }
            $row['btFrom'] = ($row['battletag'] !== '') ? 'account' : ($myRegs ? 'event' : '');
            $row['btEvent'] = ($row['btFrom'] === 'event') ? $myRegs[count($myRegs) - 1]['event'] : '';
            /* 账号里没登记战网 ID 时，用最近一次报名填写的顶上，避免看到一片空白 */
            if ($row['battletag'] === '' && $myRegs) $row['battletag'] = $myRegs[count($myRegs) - 1]['battletag'];
            $list[] = $row;
            if (count($list) >= 50) break;
        }
    }
    ok([
        'users' => $list,
        'q'     => $q,
        'mode'  => $mode,
        'total' => count($users['users']),
        'audit' => array_slice(array_reverse(load_audit()['list']), 0, 30),
    ]);
}

/* ================= 战队展示（站点级：主办方登记战队，展示页读成员的个人中心选手卡） =================
 *   GET  ?action=team_registry_list                        → 全部战队（含成员与各自选手卡，公开）
 *   POST ?action=team_registry_save { id?, name, slogan, emoji, members:[uid...] }  主办方新增/修改
 *   POST ?action=team_registry_del  { id }                主办方删除
 * 成员以账号 uid 关联，展示时直接读取该账号在个人中心维护的「选手资料」（照片/炉石年龄/最好成绩/宣言）。 */
function load_teams() {
    global $teamsFile;
    return json_read($teamsFile, ['seq' => 0, 'teams' => []]);
}
function save_teams($d) {
    global $teamsFile;
    if (!json_write($teamsFile, $d)) err('写入失败：无法保存战队数据，请检查 data/ 目录写权限', 500);
}
/* 把一个战队整理成「可公开」的结构：成员带昵称与个人中心选手卡 */
function team_public_row($t, $users) {
    $members = [];
    if (!empty($t['members']) && is_array($t['members'])) {
        foreach ($t['members'] as $uid) {
            $uid = (int)$uid;
            $u = find_user_by_id($users, $uid);
            if (!$u) continue;                       // 账号已不存在的成员跳过，展示不报错
            $pp = user_pp($users, $uid);
            $members[] = [
                'uid'    => $uid,
                'nick'   => display_name($u),
                'avatar' => (string)($u['avatar'] ?? ''),
                'pp'     => $pp,
            ];
        }
    }
    return [
        'id'       => (int)$t['id'],
        'name'     => (string)($t['name'] ?? ''),
        'slogan'   => (string)($t['slogan'] ?? ''),
        'emoji'    => (string)($t['emoji'] ?? ''),
        'members'  => $members,
        'createdAt' => (string)($t['createdAt'] ?? ''),
    ];
}

if ($action === 'team_registry_list' && $method === 'GET') {
    $users = load_users();
    $d = load_teams();
    $rows = [];
    foreach ($d['teams'] as $t) $rows[] = team_public_row($t, $users);
    /* 新建的排后面（按 id 升序），保证顺序稳定 */
    usort($rows, function ($a, $b) { return $a['id'] - $b['id']; });
    ok(['teams' => $rows]);
}

if ($action === 'team_registry_save' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    $name = clean_str($body['name'] ?? '', 30);
    if ($name === '') err('请填写战队名称（≤30 字）');
    $slogan = clean_str($body['slogan'] ?? '', 80);
    $emoji  = clean_str($body['emoji'] ?? '', 8);

    /* 成员：只保留真实存在的账号 uid，去重 */
    $users = load_users();
    $mems = [];
    if (!empty($body['members']) && is_array($body['members'])) {
        foreach ($body['members'] as $uid) {
            $uid = (int)$uid;
            if ($uid <= 0) continue;
            if (!find_user_by_id($users, $uid)) continue;
            if (!in_array($uid, $mems, true)) $mems[] = $uid;
        }
    }

    $d = load_teams();
    $id = (int)($body['id'] ?? 0);
    $now = now_str();
    if ($id > 0) {
        $idx = -1;
        foreach ($d['teams'] as $i => $t) { if ((int)$t['id'] === $id) { $idx = $i; break; } }
        if ($idx < 0) err('战队不存在或已被删除');
        $row = $d['teams'][$idx];
        $row['name'] = $name; $row['slogan'] = $slogan; $row['emoji'] = $emoji; $row['members'] = $mems;
        $d['teams'][$idx] = $row;
        audit_log('team_edit', (int)logged_uid(), '修改战队：' . $name . '（' . count($mems) . ' 名成员）');
        $saved = $row;
    } else {
        $d['seq'] = (int)($d['seq'] ?? 0) + 1;
        $id = $d['seq'];
        $saved = [
            'id' => $id, 'name' => $name, 'slogan' => $slogan, 'emoji' => $emoji,
            'members' => $mems, 'createdAt' => $now,
        ];
        $d['teams'][] = $saved;
        audit_log('team_add', (int)logged_uid(), '新增战队：' . $name . '（' . count($mems) . ' 名成员）');
    }
    save_teams($d);
    ok(['message' => '已保存', 'team' => team_public_row($saved, $users)]);
}

if ($action === 'team_registry_del' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $id = (int)($body['id'] ?? 0);
    if ($id <= 0) err('缺少战队 id');
    $d = load_teams();
    $found = null;
    $d['teams'] = array_values(array_filter($d['teams'], function ($t) use ($id, &$found) {
        if ((int)$t['id'] === $id) { $found = $t; return false; }
        return true;
    }));
    if ($found === null) err('战队不存在或已被删除');
    save_teams($d);
    audit_log('team_del', (int)logged_uid(), '删除战队：' . (string)($found['name'] ?? $id));
    ok(['message' => '已删除']);
}

/* ---------- 编辑玩家资料：用户名 / 战网 ID 唯一性校验 ---------- */
if ($action === 'admin_user_save' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $uid = (int)($body['uid'] ?? 0);
    if ($uid <= 0) err('缺少玩家');
    $users = load_users();
    $idx = wx_index_by_id($users, $uid);
    if ($idx < 0) err('账号不存在');

    $name = clean_str($body['username'] ?? '', 24);
    $bt   = clean_str($body['battletag'] ?? '', 40);
    $nick = clean_str($body['nick'] ?? '', 20);
    $contact = clean_str($body['contact'] ?? '', 100);

    /* 唯一性：用户名与战网 ID 都不能与其它账号重复（忽略大小写） */
    foreach ($users['users'] as $i => $u) {
        if ($i === $idx) continue;
        if ($name !== '' && user_kw_hit((string)($u['u'] ?? ''), $name, true)) err('用户名「' . $name . '」已被占用（' . display_name($u) . '），请换一个');
        if ($bt !== '' && user_kw_hit((string)($u['bt'] ?? ''), $bt, true)) err('战网 ID「' . $bt . '」已被占用（' . display_name($u) . '），请换一个');
    }
    /* 忽略大小写的重复也要拦住 */
    foreach ($users['users'] as $i => $u) {
        if ($i === $idx) continue;
        if ($name !== '' && mb_strtolower((string)($u['u'] ?? ''), 'UTF-8') === mb_strtolower($name, 'UTF-8')) err('用户名「' . $name . '」已被占用，请换一个');
        if ($bt !== '' && mb_strtolower((string)($u['bt'] ?? ''), 'UTF-8') === mb_strtolower($bt, 'UTF-8')) err('战网 ID「' . $bt . '」已被占用，请换一个');
    }

    $changed = [];
    if ($name !== '' && $name !== (string)$users['users'][$idx]['u']) { $users['users'][$idx]['u'] = $name; $changed[] = '用户名'; }
    if ($bt !== '' && $bt !== (string)($users['users'][$idx]['bt'] ?? '')) { $users['users'][$idx]['bt'] = $bt; $changed[] = '战网ID'; }
    if ($nick !== '' && $nick !== (string)($users['users'][$idx]['nick'] ?? '')) { $users['users'][$idx]['nick'] = $nick; $changed[] = '昵称'; }
    if ($contact !== (string)($users['users'][$idx]['contact'] ?? '')) { $users['users'][$idx]['contact'] = $contact; $changed[] = '联系方式'; }
    if (!$changed) ok(['message' => '没有需要修改的内容']);
    $btChanged = in_array('战网ID', $changed, true);
    if (!json_write($GLOBALS['usersFile'], $users)) err('写入账号数据失败，请检查 data/ 目录写权限', 500);
    audit_log('edit_user', $uid, '修改：' . implode('、', $changed));

    /* 主办方改了账号里的战网 ID：与个人中心一致，同步到该账号在各赛事的报名记录
       （已开赛 / 已结束的赛事同样更正；逐场重复校验，冲突的场次跳过） */
    $btSync = $btChanged ? sync_account_battletag((int)$uid, $bt) : null;
    $msg = '已保存（' . implode('、', $changed) . '）';
    if (is_array($btSync)) {
        $msg .= '；战网 ID 已同步到 ' . count($btSync['updated']) . ' 场赛事的报名记录';
        if (count($btSync['skipped'])) $msg .= '，' . count($btSync['skipped']) . ' 场因重复未同步';
    }
    ok(['message' => $msg, 'user' => admin_user_row($users['users'][$idx]), 'btSync' => $btSync]);
}

/* ---------- 重置玩家密码为 666666（前端需二次确认） ---------- */
if ($action === 'admin_user_reset_pw' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $uid = (int)($body['uid'] ?? 0);
    if ($uid <= 0) err('缺少玩家');
    if ($uid === (int)logged_uid()) err('不能重置当前登录的账号，请用「修改密码」');
    $users = load_users();
    $idx = wx_index_by_id($users, $uid);
    if ($idx < 0) err('账号不存在');
    $u = $users['users'][$idx];

    $users['users'][$idx]['p'] = password_hash('666666', PASSWORD_BCRYPT);
    if (!json_write($GLOBALS['usersFile'], $users)) err('写入账号数据失败，请检查 data/ 目录写权限', 500);
    $n = kill_user_sessions($uid);
    audit_log('reset_password', $uid, '重置为 666666；失效会话 ' . $n . ' 个');

    ok([
        'message'  => '已将「' . display_name($u) . '」的密码重置为 666666，该账号所有登录状态已失效，需重新登录',
        'username' => (string)($u['u'] ?? ''),
        'nick'     => display_name($u),
        'killed'   => $n,
        'user'     => admin_user_row($users['users'][$idx]),
    ]);
}

/* ---------- 操作日志（最近 200 条） ---------- */
if ($action === 'audit_list' && $method === 'GET') {
    need_admin();
    $d = load_audit();
    $umap = users_map(load_users());
    $rows = [];
    foreach (array_slice(array_reverse($d['list']), 0, 200) as $r) {
        $au = (int)($r['adminUid'] ?? 0);
        $tu = (int)($r['targetUid'] ?? 0);
        $rows[] = [
            'id'        => (int)($r['id'] ?? 0),
            'type'      => (string)($r['type'] ?? ''),
            'adminUid'  => $au,
            'adminName' => isset($umap[$au]) ? display_name($umap[$au]) : ('#' . $au),
            'targetUid' => $tu,
            'targetName'=> isset($umap[$tu]) ? display_name($umap[$tu]) : ('#' . $tu),
            'detail'    => (string)($r['detail'] ?? ''),
            'ip'        => (string)($r['ip'] ?? ''),
            'at'        => (string)($r['at'] ?? ''),
        ];
    }
    ok(['list' => $rows, 'total' => count($d['list'])]);
}

/* ---------- 多赛事：赛事中心列表（公开，含登录态与我的报名状态） ---------- */
if ($action === 'event_list' && $method === 'GET') {
    $reg = load_reg();
    $users = load_users();
    $uid = logged_uid();
    $umap = users_map($users);
    $list = [];
    foreach ($reg['list'] as $meta) {
        $slug = (string)$meta['slug'];
        $dir = $GLOBALS['eventsDir'] . '/' . $slug;
        if (!is_dir($dir)) continue;
        $GLOBALS['eventFile']   = $dir . '/event.json';
        $GLOBALS['playersFile'] = $dir . '/players.json';
        $GLOBALS['matchesFile'] = $dir . '/matches.json';
        $ev = load_event();
        /* 隐藏赛事（event.json 里 hidden=true）：不在首页 / 赛事中心展示，管理员仍可见，改回 false 即可重新开放 */
        $hidden = !empty($ev['hidden']);
        if ($hidden && !is_admin()) continue;
        $players = load_players();
        $approved = 0;
        foreach ($players['list'] as $r) {
            if ($r['status'] === 'approved') $approved++;
        }
        $mine = null;
        if ($uid) {
            $r = find_reg_by_uid($players, $uid);
            if ($r) $mine = [
                'status' => $r['status'],
                'battletag' => $r['battletag'],
                'time' => $r['time'],
                'approvedAt' => $r['approvedAt'] ?? '',
            ];
        }
        $champInfo = null;
        if ($ev['champion']) {
            foreach ($players['list'] as $r) {
                if ((int)$r['uid'] === (int)$ev['champion']) {
                    $champInfo = public_player((int)$r['uid'], $r, $umap);
                    break;
                }
            }
        }
        $list[] = [
            'slug' => $slug,
            'name' => $ev['name'],
            'hidden' => $hidden,
            'subtitle' => $ev['subtitle'],
            'organizer' => $ev['organizer'],
            'contact' => $ev['contact'],
            'place' => (string)$ev['place'],                 // 比赛地点（空 = 线上赛）
            'schedule' => $ev['schedule'] ?? '',
            'kickoff' => $ev['kickoff'] ?? '',
            'stage' => $ev['stage'],
            'regOpen' => reg_is_open($ev),
            'regFull' => reg_full($ev, $players),
            'regLimit' => (int)$ev['regLimit'],
            'regUsed' => reg_used_count($players),
            'autoApprove' => !empty($ev['autoApprove']),
            'regDeadline' => $ev['regDeadline'],
            'regOpenAt' => $ev['regOpenAt'] ?? '',
            /* 内部报名密码：只告诉前端「是否已设置」与提示文案，绝不回传密码本身 */
            'regPassSet' => !empty($ev['regPass']),
            'regPassHint' => (string)($ev['regPassHint'] ?? ''),
            'round' => (int)$ev['round'],
            'champion' => $ev['champion'],
            'championInfo' => $champInfo,
            'groups' => $ev['groups'] ?? [],
            'playerCount' => count($players['list']),
            'approvedCount' => $approved,
            'mine' => $mine,
            'updated' => $ev['updated'],
            'lottery' => lottery_summary_at($dir),   // 已开启抽奖则带上摘要，供首页宣传条使用
        ];
    }
    $login = null;
    $admin = is_admin();
    if ($uid) {
        $u = find_user_by_id($users, $uid);
        if ($u) $login = ['uid' => $uid, 'username' => $u['u'], 'nick' => display_name($u)];
    }
    // 报名阶段在前，进行中次之，已结束最后；同阶段内新创建的排前
    $rank = ['signup' => 0, 'active' => 1, 'finished' => 2];
    usort($list, function ($a, $b) use ($rank) {
        $ra = (int)($a['regOpen'] ? 0 : ($rank[$a['stage']] ?? 9));
        $rb = (int)($b['regOpen'] ? 0 : ($rank[$b['stage']] ?? 9));
        if ($ra !== $rb) return $ra <=> $rb;
        return strcmp((string)$b['updated'], (string)$a['updated']);
    });
    ok(['events' => $list, 'login' => $login, 'admin' => $admin]);
}

/* ---------- 我的报名：当前登录用户已报名的全部赛事（站点级聚合，需登录）----------
 * 权限：强制登录（未登录返回 401，前端跳转登录页）；只按 $_SESSION 里的 uid 过滤，
 *       永远只返回本人报名记录，不泄露他人报名数据。
 * 排序：默认按「报名时间」倒序（同一时间按赛事名兜底）。
 * 参数：status = all | pending | approved | rejected（默认 all）
 *       page   默认 1；pageSize 默认 8，取值 1~50
 * 返回：list（分页后的报名条目）+ total / page / pageSize / hasMore / counts（各状态数量） */
if ($action === 'my_regs' && $method === 'GET') {
    $uid = need_login();

    $status = isset($_GET['status']) ? strtolower(trim((string)$_GET['status'])) : 'all';
    if (!in_array($status, ['all', 'pending', 'approved', 'rejected'], true)) $status = 'all';
    $page = max(1, (int)($_GET['page'] ?? 1));
    $pageSize = (int)($_GET['pageSize'] ?? 8);
    if ($pageSize < 1 || $pageSize > 50) $pageSize = 8;

    $reg = load_reg();
    $counts = ['all' => 0, 'pending' => 0, 'approved' => 0, 'rejected' => 0];
    $rows = [];
    foreach ($reg['list'] as $meta) {
        $slug = (string)$meta['slug'];
        $dir = $GLOBALS['eventsDir'] . '/' . $slug;
        if (!is_dir($dir)) continue;
        $GLOBALS['eventFile']   = $dir . '/event.json';
        $GLOBALS['playersFile'] = $dir . '/players.json';
        $ev = load_event();
        if (!empty($ev['hidden']) && !is_admin()) continue;        // 隐藏赛事对普通用户不可见
        $r = find_reg_by_uid(load_players(), $uid);                // 只取当前登录 uid 的那一条
        if (!$r) continue;
        $st = in_array((string)($r['status'] ?? ''), ['pending', 'approved', 'rejected'], true)
            ? (string)$r['status'] : 'pending';
        $slot = slot_of($r);
        $counts['all']++;
        $counts[$st]++;
        $rows[] = [
            'slug'        => $slug,
            'name'        => (string)$ev['name'],
            'subtitle'    => (string)$ev['subtitle'],
            'organizer'   => (string)$ev['organizer'],
            'place'       => (string)$ev['place'],
            'stage'       => (string)$ev['stage'],
            'regOpen'     => reg_is_open($ev),
            'kickoff'     => (string)($ev['kickoff'] ?? ''),
            'schedule'    => (string)($ev['schedule'] ?? ''),
            'regDeadline' => (string)$ev['regDeadline'],
            'status'      => $st,
            'slot'        => $slot,
            'reason'      => (string)($r['reason'] ?? ''),
            'outReason'   => (string)($r['outReason'] ?? ''),
            'battletag'   => (string)($r['battletag'] ?? ''),
            'server'      => (string)($r['server'] ?? ''),
            'team'        => (string)($r['team'] ?? ''),
            'time'        => (string)($r['time'] ?? ''),
            'approvedAt'  => (string)($r['approvedAt'] ?? ''),
            /* 与 POST unapply 的规则保持一致：赛程未开始（signup）才允许自行取消，淘汰/作废的不再提供 */
            'canUnapply'  => ((string)$ev['stage'] === 'signup' && $slot !== 'out'),
        ];
    }
    /* 报名时间倒序（"Y-m-d H:i:s" 定长文本可直接比较），缺时间的排到最后 */
    usort($rows, function ($a, $b) {
        $x = (string)$a['time'];
        $y = (string)$b['time'];
        if ($x === $y) return strcmp((string)$a['name'], (string)$b['name']);
        if ($x === '') return 1;
        if ($y === '') return -1;
        return strcmp($y, $x);
    });
    $filtered = ($status === 'all') ? $rows : array_values(array_filter($rows, function ($r) use ($status) {
        return $r['status'] === $status;
    }));
    $total  = count($filtered);
    $offset = ($page - 1) * $pageSize;
    $pageRows = array_slice($filtered, $offset, $pageSize);

    $users = load_users();
    $u = find_user_by_id($users, (int)$uid);
    ok([
        'login'    => $u
            ? ['uid' => (int)$uid, 'username' => (string)$u['u'], 'nick' => display_name($u)]
            : ['uid' => (int)$uid, 'username' => '', 'nick' => ''],
        'list'     => $pageRows,
        'total'    => $total,
        'page'     => $page,
        'pageSize' => $pageSize,
        'hasMore'  => ($offset + count($pageRows)) < $total,
        'counts'   => $counts,
    ]);
}

/* ---------- 魔王杯参与次数（数据源 data/mowang_history.json，由 _build_mowang_history.py 生成）----------
 * 口径：统计过往届次的参赛情况；身份按「战网 ID #编号」识别，改名不影响匹配；
 * 站点账号已由生成脚本按编号预先关联（byUid），查不到时再按编号 / 归一化名字兜底。 */

function mowang_history_data() {
    static $h = null;
    if ($h !== null) return $h;
    global $rootDir;
    $h = json_read($rootDir . '/mowang_history.json', null);
    if (!is_array($h)) $h = [];
    return $h;
}

/** 战网 ID 编号：兼容全角＃，取 #后 3-6 位数字 */
function mowang_bt_num($s) {
    return preg_match('/[＃#]\s*(\d{3,6})/u', (string)$s, $m) ? $m[1] : '';
}

/** 名字归一化（与生成脚本的 norm_name 口径一致）：去括号备注/分隔符/空白/符号后转小写 */
function mowang_norm_name($s) {
    $s = (string)$s;
    $s = preg_replace('/[（(].*?[)）]/u', '', $s);
    $s = str_replace(['　', '＃', '｜'], ['', '#', '|'], $s);
    $s = preg_replace('/[\s丨｜\/\|、，,._\-·…]/u', '', $s);
    $s = preg_replace('/[^\w\x{4e00}-\x{9fff}\x{3040}-\x{30ff}\x{ac00}-\x{d7af}]/u', '', $s);
    return function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
}

function mowang_edition_labels($h) {
    $map = [];
    foreach ((array)($h['editions'] ?? []) as $e) $map[(int)$e['n']] = (string)$e['label'];
    return $map;
}

function mowang_format_hit($hit, $labels) {
    $ns = array_map('intval', (array)($hit['editions'] ?? []));
    sort($ns);
    return [
        'count'    => (int)($hit['count'] ?? count($ns)),
        'editions' => $ns,
        'editionLabels' => array_map(function ($n) use ($labels) {
            return isset($labels[$n]) ? $labels[$n] : ('第' . $n . '届');
        }, $ns),
        'names'    => array_values((array)($hit['names'] ?? [])),
        'nums'     => array_values((array)($hit['nums'] ?? [])),
        'uids'     => array_map('intval', (array)($hit['uids'] ?? [])),
    ];
}

/* 选手端：查自己的魔王杯参与次数（登录即可，无需赛事上下文）
 * 识别原则（主办方确认）：只按「名字」匹配 —— 站点昵称 / 战网ID名字部分与名单名字一致才算；
 * 编号仅参考（同编号可以是不同人），不用于身份识别。 */
if ($action === 'mowang_me' && $method === 'GET') {
    $uid = need_login();
    $h = mowang_history_data();
    $labels = mowang_edition_labels($h);
    $users = load_users();
    $u = find_user_by_id($users, (int)$uid);
    $bt   = $u ? (string)($u['bt'] ?? '') : '';
    $nick = $u ? display_name($u) : '';
    $hit = null; $via = '';
    if (isset($h['byUid'][(string)$uid])) {
        $hit = $h['byUid'][(string)$uid]; $via = 'uid';
    } else {
        // 先精确，再模糊（名字互相包含，如「南曦」↔「啤酒屋丨南曦」）
        $cands = [];
        foreach ([$nick, preg_replace('/[#＃]\s*\d{3,6}\s*$/u', '', $bt)] as $cand) {
            $nk = mowang_norm_name((string)$cand);
            if ($nk !== '') $cands[] = $nk;
        }
        foreach ($cands as $nk) {
            if (isset($h['byName'][$nk])) { $hit = $h['byName'][$nk]; $via = 'name'; break; }
        }
        if ($hit === null) {
            foreach ($cands as $nk) {
                foreach ((array)($h['byName'] ?? []) as $k => $v) {
                    if (strpos($k, $nk) !== false || strpos($nk, $k) !== false) {
                        $hit = $v; $via = 'fuzzy'; break 2;
                    }
                }
            }
        }
    }
    ok([
        'label'    => (string)($h['label'] ?? '魔王杯'),
        'editions' => array_values((array)($h['editions'] ?? [])),
        'matched'  => $via,
        'battletag'=> $bt,
        'record'   => $hit ? mowang_format_hit($hit, $labels) : null,
    ]);
}

/* 选手端：魔王杯往届参与查询（登录即可，支持模糊匹配，列出多条结果）
 * 身份只按「名字」匹配：先精确，再包含式模糊；编号仅参考（同编号可以是不同人）。 */
if ($action === 'mowang_query' && $method === 'GET') {
    need_login();
    $q = clean_str($_GET['q'] ?? '', 60);
    if ($q === '') err('请输入要查询的名字');
    $h = mowang_history_data();
    $labels = mowang_edition_labels($h);
    $users = load_users();
    $umap = users_map($users);

    $num = mowang_bt_num($q);
    if (ctype_digit($q) && strlen($q) >= 3 && strlen($q) <= 6) $num = $q;
    $nm = mowang_norm_name(preg_replace('/[#＃]\s*\d{3,6}/u', '', $q));

    $found = [];   // key => hit
    if ($nm !== '') {
        // ① 精确命中
        if (isset($h['byName'][$nm])) {
            $found['name:' . $nm] = $h['byName'][$nm];
        }
        // ② 模糊命中：查询词是名单名字的一部分，或名单名字是查询词的一部分
        if (count($found) < 20) {
            foreach ((array)($h['byName'] ?? []) as $k => $v) {
                if ($k === $nm) continue;
                if (strpos($k, $nm) !== false || strpos($nm, $k) !== false) {
                    $found['name:' . $k] = $v;
                    if (count($found) >= 20) break;
                }
            }
        }
    }
    // uid 查询（生成脚本已按名字规则预挂靠）
    if (ctype_digit($q) && isset($h['byUid'][(string)(int)$q])) {
        $found['uid:' . (int)$q] = $h['byUid'][(string)(int)$q];
    }

    $out = [];
    foreach ($found as $k => $hit) {
        $row = mowang_format_hit($hit, $labels);
        $row['key'] = (string)$k;
        $row['nicknames'] = array_values(array_unique(array_map(function ($uid) use ($umap) {
            return isset($umap[$uid]) ? display_name($umap[$uid]) : ('选手#' . $uid);
        }, $row['uids'])));
        $out[] = $row;
        if (count($out) >= 20) break;
    }
    // 编号仅供参考：输入纯编号时提示该编号对应哪些名字，让选手按名字再查
    $numInfo = ($nm === '' && $num !== '' && isset($h['byNum'][$num])) ? $h['byNum'][$num] : null;
    ok([
        'label'   => (string)($h['label'] ?? '魔王杯'),
        'q'       => $q,
        'matches' => $out,
        'numInfo' => $numInfo,
    ]);
}

/* ---------- 多赛事：创建新赛事（管理员） ---------- */
if ($action === 'event_new' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $slug = clean_str($body['slug'] ?? '', 40);
    $name = clean_str($body['name'] ?? '', 60);
    $subtitle = clean_str($body['subtitle'] ?? '', 100);
    $organizer = clean_str($body['organizer'] ?? '', 40);
    if ($slug === '' || !slug_ok($slug)) err('赛事标识需为 2~40 位英文/数字/下划线/连字符，用于网址与数据目录（创建后不可修改）');
    if (mb_strlen($name) < 2) err('请填写赛事名称');
    $reg = load_reg();
    if (reg_find($reg, $slug)) err('该赛事标识已被使用，请换一个（如 zhangge-cup-2）');
    $dir = $GLOBALS['eventsDir'] . '/' . $slug;
    ensure_event_dirs($dir);

    $GLOBALS['eventFile'] = $dir . '/event.json';
    $ev = load_event();
    $ev['name'] = $name;
    $ev['subtitle'] = $subtitle;
    $ev['organizer'] = $organizer !== '' ? $organizer : '赛事组委会';
    $ev['regOpen'] = array_key_exists('regOpen', $body) ? !empty($body['regOpen']) : true;
    $ev['autoApprove'] = array_key_exists('autoApprove', $body) ? !empty($body['autoApprove']) : true;
    $ev['regDeadline'] = clean_str($body['regDeadline'] ?? '', 30);
    $ev['notice'] = '';
    $ev['intro'] = '';
    $ev['rules'] = '';
    $ev['groups'] = [];
    $ev['stage'] = 'signup';
    $ev['round'] = 0;
    $ev['champion'] = null;
    $ev['updated'] = now_str();
    if (!save_event($ev)) err('创建赛事失败：无法写入赛事数据目录，请检查 data/events 写权限', 500);

    $GLOBALS['playersFile'] = $dir . '/players.json';
    json_write($GLOBALS['playersFile'], ['list' => []]);
    $GLOBALS['matchesFile'] = $dir . '/matches.json';
    json_write_matches_empty();
    $GLOBALS['sponsorFile'] = $dir . '/sponsor.json';
    json_write($GLOBALS['sponsorFile'], load_sponsor());

    $reg['seq']++;
    $reg['list'][] = ['id' => (int)$reg['seq'], 'slug' => $slug, 'name' => $name, 'created' => now_str()];
    if (!save_reg($reg)) err('注册表保存失败，请检查 data/ 写权限', 500);
    ok(['slug' => $slug, 'message' => '赛事「' . $name . '」已创建，可点击进入设置报名规则与赛事手册']);
}

/* ---------- 开启下一期：以现有赛事为模板创建新一期（管理员） ----------
 * 复用本届的赛制 / 规则 / 公告 / 赛程等设置，新建一个独立赛事目录（新 slug），
 * 本期成绩与名单默认不带入（可选带入名单）；原赛事数据原样保留，可选在赛事中心封存隐藏。
 * 参数：source(源 slug)、slug(新 slug)、name(新名称)、subtitle、organizer、
 *       copyConfig(默认 true 复用设置)、copyPlayers(默认 false 带入名单)、archiveSource(默认 false 封存源赛事) */
if ($action === 'event_clone' && $method === 'POST') {
    need_admin();
    $body = req_json_body('开启下一期');
    $source = clean_str($body['source'] ?? '', 40);
    $slug   = clean_str($body['slug'] ?? '', 40);
    $name   = clean_str($body['name'] ?? '', 60);
    if ($source === '' || !slug_ok($source)) err('源赛事标识无效');
    if ($slug === '' || !slug_ok($slug)) err('新赛事标识需为 2~40 位英文/数字/下划线/连字符，用于网址与数据目录（创建后不可修改）');
    if (mb_strlen($name) < 2) err('请填写新一期赛事名称');
    if (strcasecmp($slug, $source) === 0) err('新赛事标识不能与源赛事相同，请换一个（如 ' . $slug . '-2）');

    $reg = load_reg();
    if (!reg_find($reg, $source)) err('找不到源赛事：' . $source, 404);
    if (reg_find($reg, $slug)) err('该赛事标识已被使用，请换一个（如 ' . $slug . '-2）');

    $srcDir = $GLOBALS['eventsDir'] . '/' . $source;
    $srcEv  = json_read($srcDir . '/event.json', []);
    if (!is_array($srcEv) || !$srcEv) err('源赛事数据缺失：' . $source, 404);

    /* 新目录 */
    $dir = $GLOBALS['eventsDir'] . '/' . $slug;
    ensure_event_dirs($dir);
    $GLOBALS['tDir']        = $dir;
    $GLOBALS['eventFile']   = $dir . '/event.json';
    $GLOBALS['playersFile'] = $dir . '/players.json';
    $GLOBALS['matchesFile'] = $dir . '/matches.json';
    $GLOBALS['sponsorFile'] = $dir . '/sponsor.json';
    $GLOBALS['upDir']       = $dir . '/uploads';

    /* 先按默认模板起底，再按需复用源赛事的设置（不含成绩、状态、报名密码等） */
    $ev = load_event();
    $copyConfig = array_key_exists('copyConfig', $body) ? !empty($body['copyConfig']) : true;
    if ($copyConfig) {
        $keep = ['subtitle', 'contact', 'place', 'notice', 'intro', 'rules',
                 'bestOf', 'deckRule', 'deckCount', 'banEnabled', 'banStartRound',
                 'rounds', 'bestOfs', 'regLimit', 'subLimit',
                 'format', 'gfReset', 'reportMode', 'bounty',
                 'schedule', 'kickoff', 'cardEnabled', 'cardScope', 'promos'];
        foreach ($keep as $k) {
            if (array_key_exists($k, $srcEv)) $ev[$k] = $srcEv[$k];
        }
    }
    /* 表单覆盖 */
    $ev['name'] = $name;
    if (array_key_exists('subtitle', $body)) $ev['subtitle'] = clean_str($body['subtitle'], 100);
    $organizer = clean_str($body['organizer'] ?? '', 40);
    $ev['organizer'] = $organizer !== '' ? $organizer : (string)($srcEv['organizer'] ?? '赛事组委会');
    $ev['regOpen'] = array_key_exists('regOpen', $body) ? !empty($body['regOpen']) : true;
    $ev['autoApprove'] = array_key_exists('autoApprove', $body) ? !empty($body['autoApprove']) : true;
    $ev['regDeadline'] = clean_str($body['regDeadline'] ?? '', 30);
    /* 重置状态：新一期从报名阶段开始 */
    $ev['regOpenAt'] = '';
    $ev['groups'] = [];
    $ev['stage'] = 'signup';
    $ev['round'] = 0;
    $ev['champion'] = null;
    $ev['hidden'] = false;
    $ev['updated'] = now_str();
    if (!save_event($ev)) err('创建新一期失败：无法写入赛事数据目录，请检查 data/events 写权限', 500);

    /* 名单：默认全新一期空名单；勾选则带入本届名单 */
    $copyPlayers = !empty($body['copyPlayers']);
    if ($copyPlayers) {
        $srcPlayers = json_read($srcDir . '/players.json', ['list' => []]);
        json_write($GLOBALS['playersFile'], $srcPlayers);
    } else {
        json_write($GLOBALS['playersFile'], ['list' => []]);
    }
    json_write_matches_empty();
    json_write($GLOBALS['sponsorFile'], load_sponsor());

    /* 注册新赛事 */
    $reg['seq']++;
    $reg['list'][] = ['id' => (int)$reg['seq'], 'slug' => $slug, 'name' => $name, 'created' => now_str()];
    if (!save_reg($reg)) err('注册表保存失败，请检查 data/ 写权限', 500);

    /* 可选：封存源赛事（在赛事中心隐藏，数据保留） */
    $archived = false;
    if (!empty($body['archiveSource'])) {
        $srcEv['hidden'] = true;
        $srcEv['updated'] = now_str();
        if (json_write($srcDir . '/event.json', $srcEv)) $archived = true;
    }

    $msg = '新一期「' . $name . '」已创建'
        . ($copyPlayers ? '（已带入本届名单）' : '（名单为空，可重新报名）')
        . ($archived ? '；本届已在赛事中心封存隐藏（数据保留）' : '；本届数据原样保留');
    ok(['slug' => $slug, 'message' => $msg]);
}

/* ---------- 公开：整体状态（赛事信息 + 报名名单 + 对阵表 + 我的数据） ---------- */
if ($action === 'state' && $method === 'GET') {
    $ev = load_event();
    maybe_sync_like($ev);
    $ev = load_event();
    $users = load_users();
    $players = load_players();
    $m = load_matches();
    // 兼容旧数据：分组双败「小组败者组决赛」BO 统一为 3（发现旧值时自动回写修正）
    if (ge_normalize_bo($m)) json_write($GLOBALS['matchesFile'], $m);
    $umap = users_map($users);
    $uid = logged_uid();

    // 已通过选手（公开）：正选用于参赛名单，替补单独成「替补席」
    $approved = [];
    $subs = [];
    foreach ($players['list'] as $r) {
        if ($r['status'] !== 'approved' || !isset($umap[(int)$r['uid']])) continue;
        $slot = slot_of($r);
        if ($slot === 'main') $approved[] = public_player((int)$r['uid'], $r, $umap);
        elseif ($slot === 'sub') $subs[] = public_player((int)$r['uid'], $r, $umap);
    }
    // 双战队阵营战：报名人数统计（按已通过选手所选战队）
    $vsTeams = vs_teams_view($ev);
    $teamCounts = ['A' => 0, 'B' => 0, 'none' => 0];
    if ($vsTeams) {
        foreach ($players['list'] as $r) {
            if ($r['status'] !== 'approved') continue;
            $tk = strtoupper((string)($r['team'] ?? ''));
            if ($tk !== 'A' && $tk !== 'B') { $teamCounts['none']++; continue; }
            $teamCounts[$tk]++;
        }
    }
    /* 选手卡（选手自助介绍卡）：按赛事开关（event.cardEnabled）。
       打开：下发「选手介绍」数据 + 一个门禁对象（八强选手卡同样要等「八强全部提交」才公开）；
       关闭（默认）：下空数组 + enabled=false，前端自动隐藏该区块（老缓存的前端也不会报错）。 */
    $cardOn    = !empty($ev['cardEnabled']);
    $cardsGate = [];
    $gateUids  = [];
    $cardsAdm  = false;
    if ($cardOn) {
        $cardsGate = deck_gate($ev, $m, $players, (int)$uid);
        $gateUids  = array_map('intval', (array)($cardsGate['required'] ?? []));
        foreach ((array)($cardsGate['excluded'] ?? []) as $x) $gateUids[] = (int)$x['uid'];
        $cardsAdm  = is_admin();
    }

    $out = [
        'ok' => true,
        'slug' => req_event_slug(),
        'teamCounts' => $teamCounts,
        'event' => [
            'name' => $ev['name'], 'subtitle' => $ev['subtitle'], 'organizer' => $ev['organizer'],
            'contact' => $ev['contact'], 'notice' => $ev['notice'],
            'schedule' => $ev['schedule'] ?? '', 'kickoff' => $ev['kickoff'] ?? '',
            'intro' => $ev['intro'], 'rules' => $ev['rules'],
            'promos' => promos_view($ev),
            'casters' => casters_view($ev),
            'vsTeams' => $vsTeams,
            'bestOf' => $ev['bestOf'], 'firstTo' => first_to($ev),
            'bestOfs' => $ev['bestOfs'], 'bestOfText' => best_of_text($ev),
            'deckRule' => $ev['deckRule'], 'deckRuleName' => deck_rule_label($ev['deckRule']),
            'deckRuleDesc' => deck_rule_desc($ev),
            'deckCount' => (int)$ev['deckCount'],
            'banEnabled' => ban_enabled($ev),
            'banStartRound' => ban_start_round($ev),
            'rounds' => rounds_list($ev),
            'roundsBrief' => rounds_brief($ev),
            'roundSegs' => rounds_list($ev) ? round_segments($ev) : [],
            'roundtable' => rt_cfg($ev),
            'regLimit' => (int)$ev['regLimit'],
            'regUsed' => reg_used_count($players),
            'subLimit' => sub_limit($ev),
            'subUsed' => sub_used_count($players),
            'regOpen' => reg_is_open($ev),
            'autoApprove' => !empty($ev['autoApprove']),
            'regDeadline' => $ev['regDeadline'],
            'regOpenAt' => $ev['regOpenAt'] ?? '',
            'regPassSet' => !empty($ev['regPass']),
            'groups' => $ev['groups'] ?? [],
            'stage' => $ev['stage'], 'round' => (int)$ev['round'],
            'format' => $ev['format'], 'gfReset' => !empty($ev['gfReset']),
            /* 分段赛制：下发配置与「当前处于哪一段」（runtime 由 matches.meta.format 决定） */
            'staged' => (($ev['format'] ?? 'single') === 'mixed') ? mixed_cfg($ev) : null,
            'runtimeFormat' => (string)($m['meta']['format'] ?? ($ev['format'] ?? 'single')),
            'reportMode' => $ev['reportMode'] ?? 'winner',
            'cardScope' => $ev['cardScope'] ?? 'all',        // 选手介绍展示范围：all / final8 / final4
            'cardEnabled' => !empty($ev['cardEnabled']),      // 选手卡开关（按赛事）
            'champion' => $ev['champion'],
            'championInfo' => $ev['champion'] ? (function () use ($ev, $umap, $players) {
                foreach ($players['list'] as $r) {
                    if ((int)$r['uid'] === (int)$ev['champion']) {
                        return public_player((int)$r['uid'], $r, $umap);
                    }
                }
                return null;
            })() : null,
            'updated' => $ev['updated'],
        ],
        'approvedCount' => count($approved),
        'approved' => $approved,
        'crowns' => array_keys(ev_crowns($ev)),   // 本场皇冠名单（uid 数组），前端在昵称旁显示 👑
        'substitutes' => $subs,
        'subCount' => count($subs),
        /* 选手介绍卡（按赛事开关，见 event.cardEnabled；未开启时为空数组，前端自动隐藏该区块）：
           已通过审核的卡按战队分组渲染；展示范围 all / final8 / final4；
           八强 / 擂主的卡同样要等「八强全部提交（或主办方强制解锁）」才对非管理员、非本人公开。 */
        'cards' => $cardOn ? (function () use ($players, $umap, $ev, $m, $uid, $gateUids, $cardsAdm, $cardsGate) {
            $allow = card_scope_uids($ev, $players, $m);
            $out = [];
            foreach ($players['list'] as $r) {
                if (($r['status'] ?? '') === 'rejected' || slot_of($r) === 'out') continue;
                if ($allow !== null && !in_array((int)$r['uid'], $allow, true)) continue;
                $isSelf  = ((int)$r['uid'] === (int)$uid && (int)$uid > 0);
                $isFinal = in_array((int)$r['uid'], $gateUids, true);
                /* 未解锁：八强选手卡只给管理员与本人，其余人（含未登录）拿不到 */
                if ($isFinal && !$cardsAdm && !$isSelf && empty($cardsGate['unlocked'])) continue;
                $c = card_public((int)$r['uid'], $r, $umap);
                if ($c !== null) {
                    if ($isSelf) $c['mine'] = true;
                    $out[] = $c;
                }
            }
            return $out;
        })() : [],
        'cardScope' => (string)($ev['cardScope'] ?? 'all'),
        'cardsGate' => $cardOn ? [
            'enabled'        => (bool)$cardsGate['enabled'],
            'unlocked'       => (bool)$cardsGate['unlocked'],
            'forceOpen'      => (bool)$cardsGate['forceOpen'],
            'submittedCount' => (int)$cardsGate['submittedCount'],
            'requiredCount'  => (int)$cardsGate['requiredCount'],
            'mySubmitted'    => (bool)$cardsGate['mySubmitted'],
            'myRole'         => (string)$cardsGate['myRole'],
            'myStatus'       => (string)$cardsGate['myStatus'],
        ] : ['enabled' => false],
        /* 当前登录用户的「全局选手资料」（个人中心维护）：选手卡表单以此为默认值预填，
           避免每个赛事重复填写照片 / 炉石年龄 / 最好成绩 / 比赛宣言。未登录或非选手卡赛事为 null。 */
        'meCard' => ($cardOn && $uid > 0) ? user_pp($users, $uid) : null,
        'bracket' => [
            'size' => (int)$m['meta']['size'],
            'rounds' => (int)$m['meta']['rounds'],
            'format' => $m['meta']['format'] ?? 'single',
            'k' => (int)($m['meta']['k'] ?? 0),
            // grouped / roundtable：plan 即扁平阶段计划（phase = sec/pool/pr/label/cards/bo），sections 描述分桌/分组结构
            'plan' => in_array(($m['meta']['format'] ?? 'single'), ['grouped', 'roundtable'], true)
                ? (isset($m['meta']['phases']) ? $m['meta']['phases'] : [])
                : (isset($m['meta']['plan']) ? $m['meta']['plan'] : []),
            'sections' => isset($m['meta']['sections']) ? $m['meta']['sections'] : [],
            'hasFinal' => !empty($m['meta']['hasFinal']),
            /* 单败「重排下一轮」：被重新抽签过的轮次（前端据此提示树形连线不再代表真实晋级路径） */
            'redraw' => isset($m['meta']['redrawRounds']) && is_array($m['meta']['redrawRounds'])
                ? array_values(array_map('intval', $m['meta']['redrawRounds']))
                : (isset($m['meta']['redraw']) && is_array($m['meta']['redraw'])
                    ? array_values(array_map('intval', array_keys($m['meta']['redraw']))) : []),
            'roundDone' => 0,
            /* 战队全交叉净胜赛：把两队队名与名册（uid）一并下发，前端据此画 N×N 对阵矩阵 */
            'vsRoll' => (($ev['format'] ?? 'single') === 'vsroll') ? (function () use ($ev, $players, $m) {
                $meta = (isset($m['meta']) && is_array($m['meta'])) ? $m['meta'] : [];
                $vt   = vs_teams_view($ev);
                $out  = [
                    'teamSize' => vsroll_cfg($ev)['teamSize'],
                    'names'    => [
                        'A' => (string)($meta['teams']['A'] ?? ($vt[0]['name'] ?? 'A 队')),
                        'B' => (string)($meta['teams']['B'] ?? ($vt[1]['name'] ?? 'B 队')),
                    ],
                    'roster' => ['A' => [], 'B' => []],
                ];
                foreach (['A', 'B'] as $k) {
                    $src = (isset($meta['roster'][$k]) && is_array($meta['roster'][$k]) && $meta['roster'][$k]) ? $meta['roster'][$k] : null;
                    if ($src === null) {   // 尚未生成对阵：按当前报名分队
                        $src = [];
                        foreach ($players['list'] as $r) {
                            if (($r['status'] ?? '') !== 'approved' || slot_of($r) !== 'main') continue;
                            if (strtoupper(trim((string)($r['team'] ?? ''))) === $k) $src[] = (int)$r['uid'];
                        }
                    }
                    $out['roster'][$k] = array_values(array_unique(array_map('intval', $src)));
                }
                return $out;
            })() : null,
            'matches' => build_public_matches($m, $umap, $players, $uid, $ev),
        ],
        'login' => null,
        'my' => null,
        'sponsor' => sponsor_public_view(),
        'streams' => streams_public_view(),
    ];
    if ($uid) {
        $u = find_user_by_id($users, $uid);
        $reg = find_reg_by_uid($players, $uid);
        $out['login'] = ['uid' => $uid, 'username' => $u ? $u['u'] : '', 'nick' => $u ? display_name($u) : '',
            'bt' => $u ? (string)($u['bt'] ?? '') : '', 'sv' => $u ? (string)($u['sv'] ?? '国服') : '国服'];
        /* 本账号的报名被作废（弃赛）时，找出「同一战网 ID 被保留参赛的那个账号」，
           让本人知道「不是你不能打了，而是要用那个账号登录」 —— 重复报名最常见的困惑点。 */
        $dupKeep = null;
        if ($reg && slot_of($reg) === 'out') {
            $bk = bt_key((string)($reg['battletag'] ?? ''));
            if ($bk !== '') {
                foreach ($players['list'] as $r2) {
                    if ((int)$r2['uid'] === (int)$uid) continue;
                    if (($r2['status'] ?? '') === 'rejected') continue;
                    if (slot_of($r2) === 'out') continue;
                    if (bt_key((string)($r2['battletag'] ?? '')) !== $bk) continue;
                    $ku = find_user_by_id($users, (int)$r2['uid']);
                    $dupKeep = [
                        'uid' => (int)$r2['uid'],
                        'username' => $ku ? (string)$ku['u'] : ('#' . $r2['uid']),
                        'nick' => $ku ? display_name($ku) : '',
                    ];
                    break;
                }
            }
        }
        $out['my'] = [
            'registered' => (bool)$reg,
            'reg' => $reg ? [
                'uid' => (int)$reg['uid'], 'battletag' => $reg['battletag'], 'server' => $reg['server'],
                'contact' => $reg['contact'], 'note' => $reg['note'],
                'status' => $reg['status'], 'reason' => $reg['reason'] ?? '', 'time' => $reg['time'],
                'approvedAt' => $reg['approvedAt'] ?? '',
                'slot' => slot_of($reg),
                'outReason' => (string)($reg['outReason'] ?? ''),      // 弃赛原因（重复报名 / 被替补顶替…）
                'outAt' => (string)($reg['outAt'] ?? ''),
                'dupKeep' => $dupKeep,                                  // 被作废时：该用哪个账号继续参赛
                'team' => (string)($reg['team'] ?? ''),
                'card' => card_of($reg),                                // 我的选手介绍卡（含审核状态 / 驳回原因）
            ] : null,
        ];
    }
    // 轮次完成情况
    $doneCount = 0;
    $roundStats = [];
    if (!empty($m['list'])) {
        $byRound = [];
        foreach ($m['list'] as $x) $byRound[(int)$x['round']][] = $x;
        ksort($byRound);
        foreach ($byRound as $r => $ms) {
            $total = count($ms);
            $done = count(array_filter($ms, function ($x) { return in_array($x['status'], ['confirmed', 'bye'], true); }));
            $label = (isset($ms[0]['label']) && $ms[0]['label'] !== '') ? $ms[0]['label'] : round_label($r, (int)$m['meta']['rounds']);
            $roundStats[] = ['round' => $r, 'total' => $total, 'done' => $done, 'label' => $label];
            if ($done === $total) $doneCount = max($doneCount, $r);
        }
    }
    $out['bracket']['roundStats'] = $roundStats;
    $out['bounty'] = bounty_view($ev, $players, $m, $umap);
    $out['payout'] = payout_view($ev, $players, $m, $umap);
    respond($out);
}

/* ---------- 注册账号 ---------- */
if ($action === 'register' && $method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    $username = clean_str($body['username'] ?? '', 24);
    $password = (string)($body['password'] ?? '');
    $nickname = clean_str($body['nickname'] ?? '', 20);
    $contact  = clean_str($body['contact'] ?? '', 200);

    if (!preg_match('/^[\p{L}\p{N}_\-]+$/u', $username) || mb_strlen($username) < 2) {
        err('用户名需为 2 个以上字符，仅可包含中英文、数字、下划线与连字符');
    }
    if (strlen($password) < 6) err('密码至少 6 位');
    if ($nickname === '') err('请填写昵称（昵称用于赛场上公开显示，请勿使用账号名或手机号）');

    $users = load_users();
    if (find_user_by_name($users, $username)) err('该用户名已被注册，请换一个');

    ensure_dirs();
    $uid = (int)$users['seq'] + 1;
    $users['seq'] = $uid;
    $users['users'][] = [
        'id' => $uid, 'u' => $username, 'p' => password_hash($password, PASSWORD_DEFAULT),
        'nick' => $nickname, 'contact' => $contact, 'reg' => now_str(),
    ];
    if (!json_write($GLOBALS['usersFile'], $users)) err('写入用户数据失败，请检查 data/ 目录写权限', 500);

    $_SESSION['tu_uid'] = $uid;
    session_regenerate_id(true);
    $keepTok = '';
    if (!empty($body['remember'])) { keep_session_cookie(); $keepTok = keep_login_issue($uid, false); }   // 注册即登录：同样保持 30 天
    ok(['uid' => $uid, 'message' => '注册成功，已自动登录', 'keep' => $keepTok]);
}

/* ---------- 登录（role=admin 走主办方，否则选手） ---------- */
if ($action === 'login' && $method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    $remember = !empty($body['remember']);
    if (($body['role'] ?? '') === 'admin') {
        $pwd = is_string($body['password'] ?? null) ? $body['password'] : '';
        if (!is_file($keyFile)) err('尚未设置管理密码：请先在服务器 ' . $keyFile . ' 文件中写入密码（一行文本）。', 500);
        $key = trim((string)file_get_contents($keyFile));
        if ($key === '' || !hash_equals($key, $pwd)) err('密码错误', 401);
        session_regenerate_id(true);
        $_SESSION['hs_admin'] = true;
        $keepTok = '';
        if ($remember) { keep_session_cookie(); $keepTok = keep_login_issue(0, true); }
        ok(['message' => '管理登录成功', 'admin' => true, 'keep' => $keepTok]);
    }
    $username = clean_str($body['username'] ?? '', 24);
    $password = (string)($body['password'] ?? '');
    $users = load_users();
    $u = find_user_by_name($users, $username);
    if (!$u || !password_verify($password, $u['p'])) err('用户名或密码错误', 401);
    session_regenerate_id(true);
    $_SESSION['tu_uid'] = (int)$u['id'];
    // 管理员账号（adm=1）登录后自动获得后台权限，与「管理密码」登录同权
    $isAdm = !empty($u['adm']);
    if ($isAdm) $_SESSION['hs_admin'] = true;
    $keepTok = '';
    if ($remember) { keep_session_cookie(); $keepTok = keep_login_issue((int)$u['id'], $isAdm); }
    ok([
        'uid' => (int)$u['id'],
        'nick' => display_name($u),
        'admin' => $isAdm,
        'keep' => $keepTok,
        'message' => '登录成功' . ($isAdm ? '（管理员账号）' : ''),
    ]);
}

/* ---------- 账号自助合并（选手操作）：把「另一个账号」并入当前登录账号 ---------- */
if ($action === 'account_merge' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    $key     = clean_str($body['username'] ?? '', 60);
    $pwd     = (string)($body['password'] ?? '');
    $confirm = !empty($body['confirm']);
    if ($key === '' || $pwd === '') err('请填写另一个账号的用户名（或昵称 / 战网 ID）和密码');
    if (!$confirm) err('请先勾选“我已确认”再合并');
    $users = load_users();
    $hits = find_users_flexible($users, $key);
    $hits = array_values(array_filter($hits, function ($u) use ($uid) { return (int)$u['id'] !== (int)$uid; }));
    if (!count($hits)) err('找不到这个账号，请核对用户名 / 昵称 / 战网 ID（同名账号请直接填「用户名」）');
    if (count($hits) > 1) {
        $names = [];
        foreach ($hits as $u) $names[] = (string)$u['u'];
        err('找到多个同名账号：' . implode(' / ', $names) . '，请改用「用户名」精确填写（用户名就是登录时用的那个）');
    }
    $other = $hits[0];
    if ((int)$other['id'] === (int)$uid) err('这就是你当前登录的账号，无需合并');
    if (!password_verify($pwd, (string)$other['p'])) err('该账号的密码不正确', 401);
    $st = account_merge_into((int)$other['id'], (int)$uid);
    $msg = '合并完成：报名 ' . $st['regs'] . ' 条、对阵 ' . $st['matches'] . ' 场已并入当前账号';
    if ($st['dropped']) $msg .= '（同一赛事两边都报名，丢弃重复报名 ' . $st['dropped'] . ' 条）';
    if (!empty($st['wxMoved'])) $msg .= '；微信绑定已转移到当前账号';
    if (!empty($st['wxBoth'])) $msg .= '；两边都绑过微信，已保留当前账号的绑定（如你平时用另一个微信登录，请改用该账号登录后再合并）';
    if (!empty($st['conflict'])) $msg .= '；注意：' . implode('、', $st['conflict']) . ' 出现“双方同一人”，已标记待主办方处理';
    ok(['message' => $msg, 'detail' => $st]);
}

/* ---------- 退出 ---------- */
if ($action === 'logout' && $method === 'POST') {
    keep_login_clear();
    unset($_SESSION['tu_uid'], $_SESSION['hs_admin']);
    drop_session_cookie();
    ok(['message' => '已退出登录']);
}

/* ---------- 个人中心：查看当前账号资料 ---------- */
if ($action === 'profile' && $method === 'GET') {
    $uid = need_login();
    $users = load_users();
    $u = find_user_by_id($users, $uid);
    if (!$u) err('账号不存在，请重新登录', 401);
    ok([
        'uid' => (int)$u['id'],
        'username' => $u['u'],
        'nick' => display_name($u),
        'contact' => (string)($u['contact'] ?? ''),
        'battletag' => (string)($u['bt'] ?? ''),
        'server' => (string)($u['sv'] ?? '国服'),
        'reg' => (string)($u['reg'] ?? ''),
        'admin' => !empty($u['adm']),
        'wx' => wx_user_wx($u),
        'pp' => user_pp($users, $uid),
    ]);
}

/**
 * 把账号里的战网 ID 同步到该账号在各赛事报名记录（data/events/{slug}/players.json）里的值。
 *
 * 用途：报名时把战网 ID 填错了，在个人中心「基本资料」改完后，已报名赛事里的名单/对阵
 *       也要跟着更正（否则报名记录里仍是旧 ID，名单、导出、去重都按旧值走）。
 *
 * 规则：
 *   · 已开赛 / 已结束的赛事【同样直接更新】：报名、对阵、战绩全按 uid 关联，改 ID 只影响展示；
 *   · 逐场做「同一战网 ID 只能一个人」的重复校验（与报名接口 apply 口径一致：
 *     归一化比较 bt_key、忽略本人、已驳回的不算占位），冲突的场次跳过并回报原因；
 *   · 只改 battletag，不动 server / contact / note / status / slot / time 等字段；
 *   · 传入空字符串表示「没填」——不做任何同步，避免把报名记录里的 ID 抹掉。
 *
 * @return array ['updated' => [赛事名…], 'skipped' => [['event'=>…, 'reason'=>…]…]]
 */
function sync_account_battletag($uid, $battletag) {
    global $eventsDir;
    $out = ['updated' => [], 'skipped' => []];
    $bt  = clean_str($battletag, 40);
    if ($bt === '' || bt_key($bt) === '') return $out;

    $reg = load_reg();
    foreach ($reg['list'] as $meta) {
        $slug = (string)($meta['slug'] ?? '');
        if ($slug === '' || !slug_ok($slug)) continue;
        $pf = $eventsDir . '/' . $slug . '/players.json';
        if (!is_file($pf)) continue;
        $players = json_read($pf, null);
        if (!is_array($players) || !isset($players['list']) || !is_array($players['list'])) continue;

        $idx = -1;
        foreach ($players['list'] as $i => $r) {
            if ((int)($r['uid'] ?? 0) === (int)$uid) { $idx = $i; break; }
        }
        if ($idx < 0) continue;                                   // 本场没报名
        if (bt_key((string)($players['list'][$idx]['battletag'] ?? '')) === bt_key($bt)) continue;  // 已经一致

        /* 重复校验：本场是否已有「别的账号」用这个战网 ID（已驳回的不占位，与 apply 一致） */
        $dupUid = 0;
        foreach ($players['list'] as $r) {
            if ((int)($r['uid'] ?? 0) === (int)$uid) continue;
            if (($r['status'] ?? '') === 'rejected') continue;
            if (bt_key((string)($r['battletag'] ?? '')) !== bt_key($bt)) continue;
            $dupUid = (int)$r['uid'];
            break;
        }
        if ($dupUid > 0) {
            $out['skipped'][] = ['event' => (string)($meta['name'] ?? $slug),
                'reason' => '本场已有其他账号使用该战网 ID（UID ' . $dupUid . '），请先联系主办方核对'];
            continue;
        }

        $players['list'][$idx]['battletag'] = $bt;
        if (!json_write($pf, $players)) {
            $out['skipped'][] = ['event' => (string)($meta['name'] ?? $slug), 'reason' => '写入失败（请检查赛事数据目录写权限）'];
            continue;
        }
        $out['updated'][] = (string)($meta['name'] ?? $slug);
    }
    return $out;
}

/* ---------- 个人中心：修改昵称 / 联系方式 / 用户名 / 密码 ---------- */
if ($action === 'profile_update' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    $users = load_users();
    $idx = -1;
    $me = null;
    foreach ($users['users'] as $i => $u) {
        if ((int)$u['id'] === (int)$uid) { $idx = $i; $me = $u; break; }
    }
    if ($me === null) err('账号不存在，可能已被删除，请重新登录', 401);

    $changed = false;
    $btChanged = false;
    $done = [];

    // 昵称 / 联系方式：直接可改，无需密码
    if (array_key_exists('nick', $body)) {
        $nick = clean_str($body['nick'] ?? '', 20);
        if ($nick === '') err('昵称不能为空');
        if ($nick !== (string)($me['nick'] ?? '')) { $me['nick'] = $nick; $changed = true; $done[] = '昵称'; }
    }
    if (array_key_exists('contact', $body)) {
        $contact = clean_str($body['contact'] ?? '', 200);
        if ($contact !== (string)($me['contact'] ?? '')) { $me['contact'] = $contact; $changed = true; $done[] = '联系方式'; }
    }

    // 战网 ID / 常用服务器：直接可改，无需密码；报名时会自动带出
    if (array_key_exists('bt', $body)) {
        $bt = clean_str($body['bt'] ?? '', 40);
        if (preg_match('/[\r\n\t]/', $bt)) err('战网 ID 不能包含换行或制表符');
        if ($bt !== (string)($me['bt'] ?? '')) { $me['bt'] = $bt; $changed = true; $btChanged = true; $done[] = '战网 ID'; }
    }
    if (array_key_exists('sv', $body)) {
        $sv = clean_str($body['sv'] ?? '国服', 10);
        if (!in_array($sv, ['国服', '亚服', '美服', '欧服'], true)) $sv = '国服';
        if ($sv !== (string)($me['sv'] ?? '')) { $me['sv'] = $sv; $changed = true; $done[] = '服务器'; }
    }

    // 用户名 / 密码：属于敏感操作，必须验证当前密码
    if (array_key_exists('username', $body) || array_key_exists('oldPass', $body) || array_key_exists('newPass', $body)) {
        $old = (string)($body['oldPass'] ?? '');
        if (!password_verify($old, $me['p'])) err('当前密码不正确，无法修改', 401);

        if (array_key_exists('username', $body)) {
            $username = clean_str($body['username'] ?? '', 24);
            if (!preg_match('/^[\p{L}\p{N}_\-]+$/u', $username) || mb_strlen($username) < 2) {
                err('用户名需为 2 个以上字符，仅可包含中英文、数字、下划线与连字符');
            }
            if (strcasecmp($username, (string)$me['u']) !== 0) {
                $other = find_user_by_name($users, $username);
                if ($other && (int)$other['id'] !== (int)$uid) err('该用户名已被注册，请换一个');
                $me['u'] = $username;
                $changed = true;
                $done[] = '用户名';
            }
        }
        $newPass = (string)($body['newPass'] ?? '');
        if ($newPass !== '') {
            if (strlen($newPass) < 6) err('新密码至少 6 位');
            if ($newPass === $old) err('新密码不能与当前密码相同');
            $me['p'] = password_hash($newPass, PASSWORD_DEFAULT);
            $changed = true;
            $done[] = '密码';
        }
    }

    if (!$changed) err('没有检测到需要保存的修改');
    $users['users'][$idx] = $me;
    if (!json_write($GLOBALS['usersFile'], $users)) err('写入失败：无法保存账号数据，请检查 data/ 目录写权限', 500);

    /* 战网 ID 有改动时：同步到该账号在各赛事的报名记录（已开赛 / 已结束的赛事同样直接更正）。
       逐场做重复校验，冲突的场次跳过并回报原因；不影响资料本身的保存。 */
    $btSync = null;
    if ($btChanged) $btSync = sync_account_battletag((int)$uid, (string)$me['bt']);

    ok([
        'message' => (implode('、', $done) ?: '资料') . '已更新',
        'btSync'  => $btSync,
    ]);
}

/* ---------- 个人中心：保存「选手资料」（全赛事共用的选手卡默认值）----------
 * 照片存站点级 data/profile_photos/（u{uid}_…），通过 profile_media 读取；
 * 炉石年龄 / 最好比赛成绩 / 比赛宣言为纯文本。
 * 这些资料在提交任意赛事的「我的选手卡」时自动带入（赛事页选手卡表单以此为默认值），
 * 但每条选手卡仍按赛事独立审核，互不影响。 */
if ($action === 'profile_card_save' && $method === 'POST') {
    $uid  = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    $users = load_users();
    $idx = -1; $me = null;
    foreach ($users['users'] as $i => $u) {
        if ((int)$u['id'] === (int)$uid) { $idx = $i; $me = $u; break; }
    }
    if ($me === null) err('账号不存在，请重新登录', 401);

    $pp = user_pp($users, $uid);

    /* 照片：上传新图 / 删除（站点级 profile_photos/，与赛事上传目录隔离） */
    global $ppDir;
    if (!is_dir($ppDir)) @mkdir($ppDir, 0775, true);
    if (!empty($body['photoData'])) {
        $fn = save_data_img($body['photoData'], $ppDir, 'u' . (int)$uid . '_');
        if ($fn === null) err('照片无效或超过 2.5MB，请换一张（建议 800×800 以内）');
        if ($pp['photo'] !== '' && is_file($ppDir . '/' . $pp['photo'])) @unlink($ppDir . '/' . $pp['photo']);
        $pp['photo'] = $fn;
    } elseif (!empty($body['clearPhoto'])) {
        if ($pp['photo'] !== '' && is_file($ppDir . '/' . $pp['photo'])) @unlink($ppDir . '/' . $pp['photo']);
        $pp['photo'] = '';
    }

    $pp['age']   = clean_str($body['age'] ?? '', 12);
    $pp['best']  = clean_str($body['best'] ?? '', 60);
    $pp['motto'] = clean_str($body['motto'] ?? '', 60);

    $me['pp'] = $pp;
    $users['users'][$idx] = $me;
    if (!json_write($GLOBALS['usersFile'], $users)) err('写入失败：无法保存账号数据，请检查 data/ 目录写权限', 500);

    ok(['message' => '选手资料已保存，提交赛事选手卡时会自动带入', 'pp' => $pp]);
}

/* ---------- 个人中心「选手资料」全局照片（站点级；严格限定 profile_photos/ 下 u{uid}_ 前缀文件）----------
 * 仅个人中心预览 / 选手卡表单预填使用（本人视角）；赛事页展示的卡照片仍走各场 uploads/ + card_media 门禁。 */
if ($action === 'profile_media' && $method === 'GET') {
    $file = (string)($_GET['file'] ?? '');
    if (!preg_match('/^u\d+[A-Za-z0-9_\-]*\.(png|jpe?g|webp)$/i', $file)) err('非法文件名', 400);
    $path = $GLOBALS['ppDir'] . '/' . $file;
    if (!is_file($path)) err('照片不存在', 404);
    $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
    if (!in_array($ext, ['png', 'jpeg', 'jpg', 'webp'], true)) err('仅支持图片文件', 400);
    serve_media_file($path, $ext);
}

/* ---------- 报名 / 修改报名 ---------- */
if ($action === 'apply' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    $ev = load_event();
    if (!reg_is_open($ev)) err('当前不在报名时间（赛事可能已截止或已进入赛程）');

    $battletag = clean_str($body['battletag'] ?? '', 40);
    $server = clean_str($body['server'] ?? '国服', 10);
    $contact = clean_str($body['contact'] ?? '', 200);
    $note = clean_str($body['note'] ?? '', 500);
    if ($battletag === '') err('请填写战网 ID（游戏内 ID，可能与注册账号名不同）');
    if (preg_match('/[\r\n\t]/', $battletag)) err('战网 ID 不能包含换行或制表符');
    if (!in_array($server, ['国服', '亚服', '美服', '欧服'], true)) $server = '国服';

    // 双战队阵营战：报名必须选择所属战队
    $hasVs = count(vs_teams_view($ev)) >= 2;
    $teamKey = vs_team_key($ev, $body['team'] ?? '');
    if ($teamKey === null) err('请选择所属战队');
    if ($hasVs && $teamKey === '') err('请选择所属战队（' . implode(' / ', array_map(function ($t) { return $t['name']; }, vs_teams_view($ev))) . '）');

    $users = load_users();
    $players = load_players();
    $idx = reg_by_uid_index($players, $uid);

    /* 战队全交叉净胜赛：每队正选人数上限 = 每队人数，报满只能选另一队（避免一边倒报满导致无法开赛） */
    if ($hasVs && ($ev['format'] ?? '') === 'vsroll' && !$wantSub && $teamKey !== '') {
        $tsize = vsroll_cfg($ev)['teamSize'];
        $cnt = 0;
        foreach ($players['list'] as $r) {
            if (($r['status'] ?? '') === 'rejected') continue;
            if (slot_of($r) !== 'main') continue;
            if ((int)$r['uid'] === (int)$uid) continue;                                  // 本人占用不计（可能是改队）
            if (strtoupper(trim((string)($r['team'] ?? ''))) === $teamKey) $cnt++;
        }
        if ($cnt >= $tsize) {
            $tname = $teamKey . ' 队';
            foreach (vs_teams_view($ev) as $t1) { if ($t1['key'] === $teamKey) $tname = $t1['name']; }
            err('「' . $tname . '」队正选已报满 ' . $tsize . ' 人，请选择另一支战队，或联系主办方协调');
        }
    }

    /* 同一战网 ID 在本场只能有一条有效报名：防止一个人用两个号各报一次，
       否则抽签会把他当成两个人、抽到两个不同的对手。
       （抽签前还会再按战网 ID 兜底去重一层，见 approved_uids / regs_dedupe_by_bt） */
    if (bt_key($battletag) !== '') {
        foreach ($players['list'] as $r) {
            if ((int)$r['uid'] === (int)$uid) continue;                      // 本人修改自己的报名，放行
            if (($r['status'] ?? '') === 'rejected') continue;               // 已驳回的不占位
            if (bt_key($r['battletag'] ?? '') !== bt_key($battletag)) continue;
            $ou = find_user_by_id($users, (int)$r['uid']);
            err('战网 ID「' . $battletag . '」在本场已有报名（账号：'
                . ($ou ? display_name($ou) : ('#' . $r['uid'])) . '）。'
                . '如果那是你的另一个账号，请先到「账号合并」把两个账号合并成一个，再回来报名；'
                . '如果这个战网 ID 属于别人，请联系主办方核对。');
        }
    }
    // 名额上限：新增报名、被驳回后重新提交都占用名额；仅更新已存在的（非驳回）报名不受限
    $reApply = $idx >= 0 && ($players['list'][$idx]['status'] ?? '') === 'rejected';
    // 席位：选手可主动选择「正选 / 替补」；未指定时，正选满员自动进替补席
    $wantSub = (($body['slot'] ?? '') === 'sub');
    $asSub = false;

    /* 内部报名密码：设置了密码时，「新报名 / 被驳回后重报」必须输入正确密码
       （已报名的选手回来修改资料不拦截，避免重复填） */
    if (!empty($ev['regPass']) && ($idx < 0 || $reApply)) {
        $rp = (string)($body['regPass'] ?? '');
        if ($rp === '' || !password_verify($rp, (string)$ev['regPass'])) {
            err('报名密码不正确：本场当前为内部报名阶段，请输入主办方发放的报名密码');
        }
    }
    if ($idx < 0 || $reApply) {
        if ($wantSub) {
            if (sub_limit($ev) <= 0) err('本场未设置替补席，无法报名替补');
            if (sub_full($ev, $players)) err('替补席已满（' . sub_limit($ev) . ' 席），无法再报名替补');
            $asSub = true;
        } elseif (reg_full($ev, $players)) {
            if (sub_limit($ev) > 0 && !sub_full($ev, $players)) {
                $asSub = true;
            } else {
                err('正选 ' . (int)$ev['regLimit'] . ' 人已报满'
                    . (sub_limit($ev) > 0 ? ('，替补 ' . sub_limit($ev) . ' 席也已满') : '')
                    . '，报名已截止，请联系主办方');
            }
        }
    }
    $now = now_str();
    if ($idx >= 0) {
        $curSlot = slot_of($players['list'][$idx]);
        if (!$reApply) {
            // 修改报名：允许在正选 / 替补之间切换（受对应名额限制）
            if ($wantSub && $curSlot !== 'sub') {
                if (sub_limit($ev) <= 0) err('本场未设置替补席');
                if (sub_full($ev, $players)) err('替补席已满（' . sub_limit($ev) . ' 席），无法转为替补');
                $curSlot = 'sub';
            } elseif (!$wantSub && $curSlot === 'sub') {
                if (reg_full($ev, $players)) err('正选名额已满，暂无法转为正选');
                $curSlot = 'main';
            }
        } else {
            $curSlot = $asSub ? 'sub' : 'main';
        }
        $players['list'][$idx]['battletag'] = $battletag;
        $players['list'][$idx]['server'] = $server;
        $players['list'][$idx]['contact'] = $contact;
        $players['list'][$idx]['note'] = $note;
        $players['list'][$idx]['reason'] = '';
        $players['list'][$idx]['slot'] = $curSlot;
        if ($hasVs) $players['list'][$idx]['team'] = $teamKey;
        if ($players['list'][$idx]['status'] === 'rejected') {
            // 被驳回后可重新提交 → 回到待审核/自动通过
            $players['list'][$idx]['status'] = !empty($ev['autoApprove']) ? 'approved' : 'pending';
            $players['list'][$idx]['approvedAt'] = $players['list'][$idx]['status'] === 'approved' ? $now : '';
        }
        $players['list'][$idx]['time'] = $now;
        $msg = $curSlot === 'sub'
            ? '报名信息已更新 · 当前席位：替补（正选缺席时由主办方安排顶替）'
            : '报名信息已更新';
    } else {
        $players['list'][] = [
            'uid' => $uid,
            'battletag' => $battletag, 'server' => $server, 'contact' => $contact, 'note' => $note,
            'status' => !empty($ev['autoApprove']) ? 'approved' : 'pending',
            'reason' => '', 'time' => $now,
            'approvedAt' => !empty($ev['autoApprove']) ? $now : '',
            'slot' => $asSub ? 'sub' : 'main',
            'team' => $teamKey,
        ];
        $msg = $asSub
            ? ($wantSub
                ? '报名成功 · 已加入替补席（第 ' . sub_used_count($players) . ' 席），正选有人缺席时由主办方安排顶替'
                : '报名成功 · 正选已报满，你已进入替补席（第 ' . sub_used_count($players) . ' 席），正选有人缺席时由主办方安排顶替')
            : '报名成功';
    }
    if (!json_write($GLOBALS['playersFile'], $players)) err('写入报名数据失败，请检查目录写权限', 500);

    // 报名成功后，把本次填写的战网 ID / 服务器记到账号资料，下次报名自动带出
    $uchanged = false;
    foreach ($users['users'] as $i => $u) {
        if ((int)$u['id'] === (int)$uid) {
            if ((string)($u['bt'] ?? '') !== $battletag) { $users['users'][$i]['bt'] = $battletag; $uchanged = true; }
            if ((string)($u['sv'] ?? '') !== $server) { $users['users'][$i]['sv'] = $server; $uchanged = true; }
            break;
        }
    }
    if ($uchanged) json_write($GLOBALS['usersFile'], $users);

    ok(['message' => $msg . ($idx < 0 && !empty($ev['autoApprove']) ? '，已自动通过审核' : '')]);
}

/* ---------- 提交赞助（收款码扫码支付后登记，等待主办方确认到账） ---------- */
if ($action === 'sponsor_add' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    $cfg = load_sponsor();
    if (empty($cfg['open'])) err('本场赛事当前未开放赞助');
    $sponsors = load_sponsors();

    $recipientId = (int)($body['recipient_id'] ?? 0);
    $rcpt = sponsor_recipient_by_id($sponsors, $recipientId);
    if (!$rcpt) err('收款人不存在');
    if (!in_array((int)$recipientId, array_map('intval', (array)$cfg['recipients']), true)) {
        err('该收款人未在本场启用，请重新选择');
    }
    $method = (string)($body['method'] ?? '');
    if (!in_array($method, ['wx', 'ali'], true)) err('支付渠道不正确');
    if (($method === 'wx' ? ($rcpt['wxQr'] ?? '') : ($rcpt['aliQr'] ?? '')) === '') {
        err('该收款人未提供' . method_label($method) . '收款码，请选择其他渠道或收款人');
    }
    $amountRaw = (string)($body['amount'] ?? '');
    if (!is_numeric($amountRaw) || (float)$amountRaw < (float)$cfg['min'] || (float)$amountRaw > 100000) {
        err('金额需为不小于 ' . number_format((float)$cfg['min'], 2) . ' 元的数字');
    }
    $amount = money_fmt($amountRaw);
    $note = clean_str($body['note'] ?? '', 200);        // 展示在赞助墙的留言
    $secret = clean_str($body['secret'] ?? '', 400);    // 仅主办方可见的悄悄话
    $anon = !empty($body['anon']);

    $cfg['seq']++;
    $cfg['list'][] = [
        'id' => (int)$cfg['seq'],
        'uid' => (int)$uid,
        'recipientId' => (int)$recipientId,
        'recipientName' => $rcpt['name'],
        'method' => $method,
        'amount' => $amount,
        'note' => $note,
        'secret' => $secret,
        'anon' => $anon,
        'status' => 'pending',
        'time' => now_str(),
        'confirmedAt' => '',
    ];
    if (!save_sponsor($cfg)) err('写入赞助数据失败，请检查目录写权限', 500);
    ok(['message' => '已提交赞助登记，待主办方确认到账后即显示在赞助墙。感谢支持！']);
}

/* ---------- 取消报名（赛程未开始时） ---------- */
if ($action === 'unapply' && $method === 'POST') {
    $uid = need_login();
    $ev = load_event();
    if ($ev['stage'] !== 'signup') err('赛程已开始，无法自行取消报名，请联系主办方');
    $players = load_players();
    $idx = reg_by_uid_index($players, $uid);
    if ($idx < 0) err('你还没有报名');
    array_splice($players['list'], $idx, 1);
    if (!json_write($GLOBALS['playersFile'], $players)) err('写入失败', 500);
    ok(['message' => '已取消报名']);
}

/* ---------- 上报比赛数据 ---------- */
if ($action === 'report' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    $matchId = (int)($body['match_id'] ?? 0);
    $wins = (int)($body['wins'] ?? -1);
    $opp = (int)($body['opp'] ?? -1);
    $note = clean_str($body['note'] ?? '', 300);

    $ev = load_event();
    $m = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) err('找不到该场比赛');

    $x = &$m['list'][$idx];
    if ((int)$x['playerA'] !== (int)$uid && (int)$x['playerB'] !== (int)$uid) err('你不是本场比赛的选手');
    if (in_array($x['status'], ['bye', 'confirmed'], true)) err('本场已结束，不能重复上报');
    if (match_ban_enabled($x, $ev) && !match_ban_done($x)) {
        err('本场启用职业 Ban：双方须先各自提交 Ban（双方提交后互相公开），才能上报成绩。如对手一直未提交，请联系主办方处理');
    }

    $ft = match_row_first_to($x, $ev);
    $boNow = match_row_bo($x, $ev);
    $slot = ((int)$x['playerA'] === (int)$uid) ? 'A' : 'B';
    $key = $slot === 'A' ? 'reportA' : 'reportB';
    // 比分合法性：BO 结果需一方达到该场胜场数且不能平局（每场 BO 按赛制配置/分组赛阶段随行标记变化）
    if ($wins < 0 || $opp < 0 || $wins === $opp || max($wins, $opp) !== $ft) {
        err('比分不合法：BO' . $boNow . ' 场需一方先到 ' . $ft . ' 胜，且不允许平局');
    }
    // 成绩上报方式：winner = 仅胜者上报（上报即生效）/ both = 双方上报比对（默认值取 winner，新赛事统一胜者上报）
    $winnerOnly = (($ev['reportMode'] ?? 'winner') === 'winner');
    if ($winnerOnly && $wins !== $ft) {
        err('本赛事为胜者上报：请获胜方提交「我方先到 ' . $ft . ' 胜」的比分，败方无需上报');
    }
    // 简化流程：只需上报比分与备注，不再上传战绩截图（旧赛事历史截图仍可查看）
    $x[$key] = ['uid' => (int)$uid, 'wins' => $wins, 'opp' => $opp, 'note' => $note, 'shots' => [], 'time' => now_str()];
    $x['updated'] = now_str();

    // 仅胜者上报：胜方提交后成绩立即生效，败方无需再上报
    if ($winnerOnly) {
        $x['status'] = 'confirmed';
        $x['decided'] = 'winner';
        $x['winner'] = (int)$uid;
        $x['scoreA'] = $slot === 'A' ? $wins : $opp;
        $x['scoreB'] = $slot === 'A' ? $opp : $wins;
        $x['note'] = '';
        save_matches($m);
        on_match_settled($matchId);
        ok(['message' => '胜者上报成功，成绩已确认，胜者晋级', 'status' => 'confirmed']);
    }

    $ra = $x['reportA']; $rb = $x['reportB'];
    $decided = null;
    if ($ra && $rb) {
        // 双方镜像比对
        $consistent = ((int)$ra['wins'] === (int)$rb['opp'] && (int)$ra['opp'] === (int)$rb['wins']);
        if ($consistent) {
            $a = (int)$ra['wins']; $b = (int)$ra['opp'];
            $winner = ($a === $ft) ? (int)$x['playerA'] : (int)$x['playerB'];
            $x['status'] = 'confirmed';
            $x['decided'] = 'auto';
            $x['winner'] = $winner;
            // 槽位固定语义：scoreA = playerA 的胜场，scoreB = playerB 的胜场
            $x['scoreA'] = (int)$ra['wins'];
            $x['scoreB'] = (int)$rb['wins'];
            $x['note'] = '';
            $decided = '双方上报一致，成绩通过';
        } else {
            $x['status'] = 'disputed';
            $x['note'] = '双方上报比分不一致，已标记争议等待主办方仲裁';
            $decided = '争议';
        }
    }
    save_matches($m);

    if ($x['status'] === 'confirmed') {
        // 成绩落盘；是否开启下一轮由主办方在后台点「开启下一轮」决定
        on_match_settled($matchId);
    }
    ok(['message' => $decided === null ? '上报成功，等待对方选手上报' : $decided, 'status' => $x['status']]);
}

/* ---------- 职业 Ban：可禁用的职业（八强阶段 = 对方已提交交牌表里的职业） ----------
 * 流程：双方先各自提交交牌表（只填职业 + 截图）→ 互相公开 → 各禁用对方 1 个职业。
 * 因此八强/擂主阶段的 Ban 候选【不是 11 个职业】，而是「对手本场提交的那几套职业」；
 * 对手（或自己）还没交牌表时不做候选，前端提示先补交。
 * 非八强阶段（未启用交牌表 / 未进入八强）保持原样：11 个职业里选 1 个。 */
if ($action === 'ban_options' && $method === 'GET') {
    $uid = need_login();
    $matchId = (int)($_GET['match_id'] ?? 0);
    $ev = load_event();
    $m  = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) err('找不到该场比赛');
    $x = $m['list'][$idx];
    if ((int)$x['playerA'] !== (int)$uid && (int)$x['playerB'] !== (int)$uid) err('你不是本场比赛的选手');
    if (!match_ban_enabled($x, $ev)) err('本场无需提交职业 Ban');

    $slot    = ((int)$x['playerA'] === (int)$uid) ? 'A' : 'B';
    $oppSlot = ($slot === 'A') ? 'B' : 'A';
    $oppUid  = (int)($x[$oppSlot === 'A' ? 'playerA' : 'playerB'] ?? 0);

    $d    = load_decks();
    $mine = deck_classes_of($uid, $d);
    $opp  = $oppUid > 0 ? deck_classes_of($oppUid, $d) : [];

    /* 是否走「交牌表模式」：本场属于八强 / 空降擂主阶段（交牌表只对这些选手开放） */
    $top8 = deck_stage_uids($ev, $m);
    $def  = defender_of($ev);
    $isFinal = in_array((int)$uid, $top8, true) || ($oppUid > 0 && in_array($oppUid, $top8, true))
            || ((int)$uid > 0 && (int)$uid === (int)$def['uid']) || ($oppUid > 0 && $oppUid === (int)$def['uid']);
    $dck  = deck_cfg($ev);
    $deckMode = !empty($dck['enabled']) && $isFinal;
    $stName = deck_stage_name((int)($dck['size'] ?? 8));

    $choices = []; $tip = ''; $blocked = '';
    if ($deckMode) {
        if (!$mine) {
            $blocked = '请先提交你的' . $stName . '交牌表（' . (int)$dck['count'] . ' 套职业 + 截图）—— 双方都提交后即可互相查看，再禁掉对方 1 个职业。';
        } elseif (!$opp) {
            $blocked = '对方还没有提交' . $stName . '交牌表。等他提交后，这里会列出他本场的职业供你禁用。';
        } else {
            $all = hs_classes();
            foreach ($opp as $c) {
                $i = array_search($c, $all, true);
                if ($i !== false) $choices[] = ['i' => (int)$i + 1, 'n' => $c];
            }
            $tip = '双方都已提交交牌表 —— 下面是对手本场的 ' . count($choices) . ' 个职业，选择 1 个禁用（被禁职业本场不可出场）。提交后立即锁定。';
        }
    } else {
        foreach (hs_classes() as $i => $c) $choices[] = ['i' => $i + 1, 'n' => $c];
        $tip = '从炉石传说 11 个职业中选择 1 个禁用。提交后立即锁定；双方都提交后互相公开。';
    }

    $ban     = is_array($x['ban'] ?? null) ? $x['ban'] : [];
    $mineBan = isset($ban[$slot]) ? $ban[$slot] : null;
    $oppBan  = isset($ban[$oppSlot]) ? $ban[$oppSlot] : null;
    ok([
        'mode'    => $deckMode ? 'deck' : 'free',
        'match'   => ['id' => (int)$x['id'], 'label' => (string)($x['label'] ?? ''), 'bestOf' => match_row_bo($x, $ev)],
        'mine'    => ['submitted' => count($mine) > 0, 'count' => count($mine), 'classes' => $mine],
        'opp'     => ['submitted' => count($opp) > 0, 'count' => count($opp), 'nick' => ''],
        'choices' => $choices,
        'tip'     => $tip,
        'blocked' => $blocked,
        'myBan'   => $mineBan ? ['cls' => hs_class_name((int)($mineBan['c'] ?? 0)), 'at' => (string)($mineBan['t'] ?? '')] : null,
        'oppBanDone' => !empty($oppBan),
        'open'    => match_ban_done($x),
        'deckCount' => (int)$dck['count'],
        'deckOpen'  => deck_is_open($dck, $top8),
        'stageName' => $stName,
    ]);
}

/* ---------- 职业 Ban：双方各提交禁用职业，双方提交后互相公开 ---------- */
if ($action === 'match_ban' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    $matchId = (int)($body['match_id'] ?? 0);
    $cls = (int)($body['cls'] ?? 0);

    $ev = load_event();
    if (hs_class_name($cls) === null) err('请选择要禁用的职业（炉石传说 11 个职业）');

    $m = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) err('找不到该场比赛');
    $x = &$m['list'][$idx];
    if ((int)$x['playerA'] !== (int)$uid && (int)$x['playerB'] !== (int)$uid) err('你不是本场比赛的选手');
    if (in_array($x['status'], ['bye', 'confirmed'], true)) err('本场已结束，不能提交 Ban');
    if (!match_ban_enabled($x, $ev)) {
        if (rounds_list($ev)) {
            err('本场为第 ' . match_round_no($x, $ev) . ' 轮，该轮未启用职业 Ban，无需提交');
        }
        err(ban_enabled($ev)
            ? '本场为第 ' . match_round_no($x, $ev) . ' 轮，职业 Ban 自第 ' . ban_start_round($ev) . ' 轮起启用，本场无需提交'
            : '本赛事未开启职业 Ban');
    }

    if (!is_array($x['ban'] ?? null)) $x['ban'] = ['A' => null, 'B' => null];
    $slot = ((int)$x['playerA'] === (int)$uid) ? 'A' : 'B';
    if (!empty($x['ban'][$slot])) {
        err('你已提交 Ban（' . hs_class_name((int)$x['ban'][$slot]['c']) . '）。Ban 提交后即锁定，如需更换请联系主办方重置');
    }

    /* 八强 / 擂主阶段（已启用交牌表）：只能禁用「对方已提交牌表里的职业」，
       且要求双方都已提交（先各自交职业、互相公开，再 Ban 掉对方 1 个职业）。 */
    $oppUid = (int)($slot === 'A' ? $x['playerB'] : $x['playerA']);
    $dck    = deck_cfg($ev);
    $top8   = deck_stage_uids($ev, $m);
    $def    = defender_of($ev);
    $isFinal = in_array((int)$uid, $top8, true) || ($oppUid > 0 && in_array($oppUid, $top8, true))
            || ((int)$uid === (int)$def['uid'] && (int)$def['uid'] > 0)
            || ($oppUid > 0 && $oppUid === (int)$def['uid']);
    if (!empty($dck['enabled']) && $isFinal) {
        $d     = load_decks();
        $mineC = deck_classes_of($uid, $d);
        $oppC  = $oppUid > 0 ? deck_classes_of($oppUid, $d) : [];
        $stNm  = deck_stage_name((int)($dck['size'] ?? 8));
        if (!$mineC) {
            err('请先提交你的' . $stNm . '交牌表（' . (int)$dck['count'] . ' 套职业 + 截图），双方都提交后才能 Ban');
        }
        if (!$oppC) {
            err('对方还没有提交' . $stNm . '交牌表 —— 等双方都提交后才能互相查看并 Ban');
        }
        $myName = (string)hs_class_name($cls);
        if (!in_array($myName, $oppC, true)) {
            err('只能禁用对方已提交的职业（' . implode('、', $oppC) . '），不能禁「' . $myName . '」');
        }
    }

    $x['ban'][$slot] = ['c' => $cls, 't' => now_str()];
    $x['updated'] = now_str();
    save_matches($m);

    $my = hs_class_name($cls);
    if (match_ban_done($x)) {
        $oppCls = (int)($slot === 'A' ? $x['ban']['B']['c'] : $x['ban']['A']['c']);
        ok(['message' => 'Ban 已生效并互相公开：你禁用「' . $my . '」，对方禁用「' . hs_class_name($oppCls) . '」。可以开始比赛了！']);
    }
    ok(['message' => 'Ban 提交成功（你禁用「' . $my . '」）。已锁定，等待对方提交后互相公开']);
}

/* ---------- 撤回自己的上报（对方尚未上报时） ---------- */
if ($action === 'withdraw' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    $matchId = (int)($body['match_id'] ?? 0);
    $m = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) err('找不到该场比赛');
    $x = &$m['list'][$idx];
    if ((int)$x['playerA'] !== (int)$uid && (int)$x['playerB'] !== (int)$uid) err('无权操作');
    if (!in_array($x['status'], ['pending', 'disputed'], true)) err('当前状态不可撤回');

    // 只能撤回"自己那份"；若已进入争议，仅当自己还处于可改状态？争议需主办方打回
    $slot = ((int)$x['playerA'] === (int)$uid) ? 'A' : 'B';
    $key = $slot === 'A' ? 'reportA' : 'reportB';
    $otherKey = $slot === 'A' ? 'reportB' : 'reportA';
    if (empty($x[$key])) err('你还没有上报数据');
    if (!empty($x[$otherKey])) err('对方已上报，无法单独撤回；如有问题请等待主办方处理');
    delete_report_shots($x[$key]);
    $x[$key] = null;
    $x['updated'] = now_str();
    save_matches($m);
    ok(['message' => '已撤回本次上报，可重新填写']);
}

/* ---------- 提交直播 / 转播位（公开，待主办方审核） ---------- */
if ($action === 'stream_submit' && $method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    $name = clean_str((string)($body['name'] ?? ''), 30);
    $url = trim((string)($body['url'] ?? ''));
    $platform = (string)($body['platform'] ?? 'other');
    if (mb_strlen($name) < 2) err('请填写直播间 / 主页名称（2~30 字）');
    if (!preg_match('#^https?://[^\s]+$#i', $url) || strlen($url) > 300) err('请填写有效的 http(s) 直播间链接');
    $pl = stream_platforms();
    if (!isset($pl[$platform])) $platform = 'other';
    $d = load_streams();
    if (count($d['list']) >= 100) err('申请数已达上限，请联系主办方处理');
    foreach ($d['list'] as $s) {
        if (strcasecmp((string)($s['url'] ?? ''), $url) !== 0) continue;
        if (($s['status'] ?? '') === 'approved') ok(['message' => '该直播间已通过审核，正在赛事页展示']);
        err('该链接已提交过，请等待主办方审核');
    }
    $d['seq'] = (int)($d['seq'] ?? 0) + 1;
    $d['list'][] = [
        'id' => (int)$d['seq'], 'name' => $name, 'desc' => clean_str((string)($body['desc'] ?? ''), 120),
        'url' => $url, 'platform' => $platform,
        'status' => 'pending', 'time' => now_str(),
    ];
    if (!save_streams($d)) err('保存失败，请稍后再试', 500);
    ok(['message' => '已提交，等待主办方审核，通过后会展示在赛事页']);
}

/* ---------- 主办方审核 / 删除直播 / 转播位 ---------- */
if ($action === 'stream_review' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $id = (int)($body['id'] ?? 0);
    $op = (string)($body['op'] ?? '');
    $d = load_streams();
    $idx = -1;
    foreach ($d['list'] as $i => $s) if ((int)($s['id'] ?? 0) === $id) { $idx = $i; break; }
    if ($idx === -1) err('找不到该申请');
    if ($op === 'approve') {
        $d['list'][$idx]['status'] = 'approved';
        $d['list'][$idx]['time'] = now_str();
    } elseif ($op === 'delete') {
        array_splice($d['list'], $idx, 1);
    } else {
        err('未知操作');
    }
    if (!save_streams($d)) err('保存失败，请检查赛事数据目录写权限', 500);
    ok(['message' => $op === 'approve' ? '已通过审核，展示在赛事页' : '已删除']);
}

/* ---------- 主办方在后台直接添加直播 / 转播位（免审核，保存即展示） ---------- */
if ($action === 'stream_admin_add' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $name = clean_str((string)($body['name'] ?? ''), 30);
    $url = trim((string)($body['url'] ?? ''));
    $platform = (string)($body['platform'] ?? 'other');
    if (mb_strlen($name) < 2) err('请填写直播间 / 主页名称（2~30 字）');
    if (!preg_match('#^https?://[^\s]+$#i', $url) || strlen($url) > 300) err('请填写有效的 http(s) 直播间链接');
    $pl = stream_platforms();
    if (!isset($pl[$platform])) $platform = 'other';
    $d = load_streams();
    if (count($d['list']) >= 100) err('直播 / 转播位已达上限（100 条），请先删除不需要的条目');
    foreach ($d['list'] as $s) {
        if (strcasecmp((string)($s['url'] ?? ''), $url) !== 0) continue;
        err('该链接已在列表中，请勿重复添加');
    }
    $d['seq'] = (int)($d['seq'] ?? 0) + 1;
    $d['list'][] = [
        'id' => (int)$d['seq'], 'name' => $name, 'desc' => clean_str((string)($body['desc'] ?? ''), 120),
        'url' => $url, 'platform' => $platform,
        'status' => 'approved', 'time' => now_str(),
    ];
    if (!save_streams($d)) err('保存失败，请检查赛事数据目录写权限', 500);
    ok(['message' => '已添加，立即展示在赛事页「直播 · 转播」板块']);
}

/* ---------- 收款二维码图片（公开，供扫码使用） ---------- */
if ($action === 'sponsor_media' && $method === 'GET') {
    $file = (string)($_GET['file'] ?? '');
    if (!preg_match('/^[A-Za-z0-9_\-\.]+$/', $file)) err('非法文件名');
    $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
    if (!in_array($ext, ['png', 'jpeg', 'jpg', 'webp'], true)) err('仅支持图片文件', 400);
    $path = $GLOBALS['sponsorQrDir'] . '/' . $file;
    serve_media_file($path, $ext);
}

/* ---------- 赛事交流群二维码截图（公开：必须带 e=slug，按当前赛事定位 uploads/） ---------- */
if ($action === 'group_media' && $method === 'GET') {
    $file = (string)($_GET['file'] ?? '');
    if (!preg_match('/^[A-Za-z0-9_\-\.]+$/', $file)) err('非法文件名');
    $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
    if (!in_array($ext, ['png', 'jpeg', 'jpg', 'webp'], true)) err('仅支持图片文件', 400);
    serve_media_file($GLOBALS['upDir'] . '/' . $file, $ext);
}

/* ---------- 选手介绍卡照片（必须带 e=slug；只放行 card 开头的图片，避免越权读取其它上传） ----------
 * 可见性：与八强交牌表共用同一个「统一解锁状态」（deck_gate），未解锁时拿不到八强选手卡照片；
 * 非管理员、非本人还要求该卡「已通过审核」且在后台设置的展示范围内 —— 避免绕过列表直接按文件名取图。 */
if ($action === 'card_media' && $method === 'GET') {
    $file = (string)($_GET['file'] ?? '');
    if (!preg_match('/^card[A-Za-z0-9_\-]*\.(png|jpe?g|webp)$/i', $file)) err('非法文件名');
    $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
    if (!in_array($ext, ['png', 'jpeg', 'jpg', 'webp'], true)) err('仅支持图片文件', 400);

    $owner = preg_match('/^card([0-9]+)_/', $file, $mm) ? (int)$mm[1] : 0;
    $me    = (int)logged_uid();
    if (!is_admin() && ($owner <= 0 || $owner !== $me)) {
        if ($owner <= 0) err('照片不存在', 404);              // 老命名（无法归属到选手）：仅管理员可取
        $ev = load_event(); $players = load_players(); $m = load_matches();
        $idx = reg_by_uid_index($players, $owner);
        if ($idx < 0) err('照片不存在', 404);
        $c = card_of($players['list'][$idx]);
        if ($c['status'] !== 'approved' || !card_has_content($c)) err('该选手卡尚未公示', 403);
        if ($c['photo'] === '' || basename((string)$c['photo']) !== $file) err('照片不存在', 404);
        $allow = card_scope_uids($ev, $players, $m);
        if ($allow !== null && !in_array($owner, array_map('intval', $allow), true)) err('该选手卡不在展示范围内', 403);
        $gate = deck_gate($ev, $m, $players, $me);
        $roleUids = array_map('intval', (array)$gate['required']);
        foreach ((array)$gate['excluded'] as $x) $roleUids[] = (int)$x['uid'];
        if (in_array($owner, $roleUids, true) && empty($gate['unlocked'])) {
            err('八强选手卡将在全部选手提交后公开', 403);
        }
    }
    serve_media_file($GLOBALS['upDir'] . '/' . $file, $ext);
}

/* ---------- 礼品赞助图片 / 赞助人头像（公开；站点级 action，按文件名在全部赛事中定位） ---------- */
if ($action === 'sponsor_gift_media' && $method === 'GET') {
    $file = (string)($_GET['file'] ?? '');
    if (!preg_match('/^[A-Za-z0-9_\-\.]+$/', $file)) err('非法文件名');
    $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
    if (!in_array($ext, ['png', 'jpeg', 'jpg', 'webp'], true)) err('仅支持图片文件', 400);
    $candidates = [];
    $eSlug = req_event_slug();
    if ($eSlug !== '' && is_dir($eventsDir . '/' . $eSlug)) $candidates[] = $eventsDir . '/' . $eSlug . '/uploads/' . $file;
    foreach ((glob($eventsDir . '/*/uploads/' . $file) ?: []) as $p) $candidates[] = $p;
    foreach ($candidates as $path) {
        if (is_file($path)) serve_media_file($path, $ext);
    }
    err('文件不存在', 404);
}

/* ---------- 败者提现收款码（需登录） ---------- */
if ($action === 'payout_media' && $method === 'GET') {
    need_login();
    $file = (string)($_GET['file'] ?? '');
    if (!preg_match('/^[A-Za-z0-9_\-\.]+$/', $file)) err('非法文件名');
    $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
    if (!in_array($ext, ['png', 'jpeg', 'jpg', 'webp'], true)) err('仅支持图片文件', 400);
    serve_media_file($GLOBALS['upDir'] . '/' . $file, $ext);
}

/* ---------- B 站点赞数同步（主办方） ---------- */
if ($action === 'bili_like_sync' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $likeUrl = clean_str($body['likeUrl'] ?? '', 300);
    if ($likeUrl === '') err('请先填写 B 站视频链接');
    $like = bili_fetch_like($likeUrl);
    if ($like === null) err('抓取失败：请检查链接是否为有效的 B 站视频（含 BV 号），稍后重试或手动填写点赞数');
    $ev = load_event();
    $b = load_bounty($ev);
    $b['likeUrl'] = $likeUrl;
    $b['likeCount'] = $like;
    $b['likeFetchedAt'] = now_str();
    unset($b['loserKeepPct']);
    $ev['bounty'] = $b;
    if (!save_event($ev)) err('保存失败，请检查赛事数据目录写权限', 500);
    ok(['message' => '已同步 B 站点赞数：' . $like, 'likeCount' => $like]);
}

/* ---------- 败者自助提现登记 ---------- */
if ($action === 'payout_submit' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    $ev = load_event();
    $players = load_players();
    $m = load_matches();
    $umap = users_map(load_users());
    $c = bounty_calc($ev, $players, $m);
    $b = $c['b'];
    if (!$b['enabled']) err('本场未开启奖池 / 提现');
    if (!isset($c['eliminated'][$uid]) || isset($c['quit'][$uid])) err('只有已被淘汰的选手可以登记提现');
    $amount = $c['wallet'][$uid] ?? 0;
    if ($amount < $b['minPayout']) err('可提现金额不足 ¥' . $b['minPayout'] . '，无法登记');

    $method = ($body['method'] ?? '') === 'ali' ? 'ali' : 'wx';
    $account = clean_str($body['account'] ?? '', 100);
    $note = clean_str($body['note'] ?? '', 200);

    $po = load_payouts();
    $idx = -1;
    foreach ($po['list'] as $i => $f) { if ((int)$f['uid'] === (int)$uid) { $idx = $i; break; } }
    if ($idx >= 0 && ($po['list'][$idx]['status'] ?? '') === 'paid') err('该场提现已打款，无法修改');
    if ($idx < 0) {
        $po['seq'] = (int)($po['seq'] ?? 0) + 1;
        $rec = ['id' => (int)$po['seq'], 'uid' => (int)$uid, 'amount' => money_fmt($amount),
                'method' => $method, 'account' => $account, 'note' => $note, 'img' => '',
                'status' => 'pending', 'time' => now_str()];
        $po['list'][] = $rec;
        $idx = count($po['list']) - 1;
    }
    $rec = $po['list'][$idx];
    $rec['amount'] = money_fmt($amount);          // 金额由系统按赛果计算，防篡改
    $rec['method'] = $method;
    $rec['account'] = $account;
    $rec['note'] = $note;
    if (!empty($body['imgData'])) {
        $fn = save_data_img($body['imgData'], $GLOBALS['upDir'], 'po' . (int)$rec['id'] . '_');
        if ($fn === null) err('收款码图片无效或超过 2.5MB，请重试');
        if (!empty($rec['img']) && is_file($GLOBALS['upDir'] . '/' . $rec['img'])) @unlink($GLOBALS['upDir'] . '/' . $rec['img']);
        $rec['img'] = $fn;
    } elseif (!empty($body['clearImg'])) {
        if (!empty($rec['img']) && is_file($GLOBALS['upDir'] . '/' . $rec['img'])) @unlink($GLOBALS['upDir'] . '/' . $rec['img']);
        $rec['img'] = '';
    }
    if ($rec['account'] === '' && $rec['img'] === '') err('请填写收款账号或上传收款码');
    $po['list'][$idx] = $rec;
    if (!save_payouts($po)) err('保存失败，请检查 data/ 写权限', 500);
    ok(['message' => '提现登记已提交，待主办方核对打款']);
}

/* ---------- 撤回提现登记 ---------- */
if ($action === 'payout_cancel' && $method === 'POST') {
    $uid = need_login();
    $po = load_payouts();
    foreach ($po['list'] as $i => $f) {
        if ((int)$f['uid'] !== (int)$uid) continue;
        if (($f['status'] ?? '') === 'paid') err('提现已打款，无法撤回');
        if (!empty($f['img']) && is_file($GLOBALS['upDir'] . '/' . $f['img'])) @unlink($GLOBALS['upDir'] . '/' . $f['img']);
        array_splice($po['list'], $i, 1);
        if (!save_payouts($po)) err('保存失败，请检查 data/ 写权限', 500);
        ok(['message' => '已撤回提现登记，可重新填写']);
    }
    err('你还没有提现登记');
}

/* ---------- 主办方处理提现登记 ---------- */
if ($action === 'admin_payout_decide' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $id = (int)($body['id'] ?? 0);
    $act = (string)($body['act'] ?? '');
    if (!in_array($act, ['paid', 'del'], true)) err('非法操作');
    $po = load_payouts();
    $idx = -1;
    foreach ($po['list'] as $i => $f) { if ((int)$f['id'] === $id) { $idx = $i; break; } }
    if ($idx < 0) err('提现登记不存在');
    if ($act === 'paid') {
        if (($po['list'][$idx]['status'] ?? '') === 'paid') err('该登记已标记打款');
        $po['list'][$idx]['status'] = 'paid';
        $msg = '已标记为已打款，选手端状态同步更新';
    } else {
        if (!empty($po['list'][$idx]['img']) && is_file($GLOBALS['upDir'] . '/' . $po['list'][$idx]['img'])) @unlink($GLOBALS['upDir'] . '/' . $po['list'][$idx]['img']);
        array_splice($po['list'], $idx, 1);
        $msg = '已删除该条提现登记';
    }
    if (!save_payouts($po)) err('保存失败，请检查 data/ 写权限', 500);
    ok(['message' => $msg]);
}

/* ---------- 礼品 / 实物赞助保存（主办方） ---------- */
if ($action === 'admin_sponsor_item_save' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $sponsorName = clean_str($body['sponsorName'] ?? '', 40);
    $itemName = clean_str($body['itemName'] ?? '', 60);
    $itemDesc = clean_str($body['itemDesc'] ?? '', 200);
    $qty = max(1, min(9999, (int)($body['qty'] ?? 1)));
    if ($sponsorName === '') err('请填写赞助人 / 单位');
    if ($itemName === '') err('请填写礼品名称');

    $cfg = load_sponsor();
    $id = (int)($body['id'] ?? 0);
    $idx = -1;
    if ($id > 0) {
        foreach ($cfg['list'] as $i => $f) {
            if ((int)$f['id'] === $id && ($f['type'] ?? '') === 'item') { $idx = $i; break; }
        }
        if ($idx < 0) err('礼品赞助记录不存在');
    }

    $rec = $idx >= 0 ? $cfg['list'][$idx] : [];
    $rec['type'] = 'item';
    $rec['sponsorName'] = $sponsorName;
    $rec['itemName'] = $itemName;
    $rec['itemDesc'] = $itemDesc;
    $rec['qty'] = $qty;
    $rec['status'] = $rec['status'] ?? 'confirmed';
    $rec['time'] = $idx >= 0 ? ($rec['time'] ?? now_str()) : now_str();
    $rec['confirmedAt'] = $rec['confirmedAt'] ?? now_str();

    if (!empty($body['imgData'])) {
        $fn = save_data_img($body['imgData'], $GLOBALS['upDir'], 'g' . ($id > 0 ? $id : 'n') . '_img_');
        if ($fn === null) err('礼品图片无效或超过 2.5MB，请重试');
        if (!empty($rec['img']) && is_file($GLOBALS['upDir'] . '/' . $rec['img'])) @unlink($GLOBALS['upDir'] . '/' . $rec['img']);
        $rec['img'] = $fn;
    } elseif (!empty($body['clearImg'])) {
        if (!empty($rec['img']) && is_file($GLOBALS['upDir'] . '/' . $rec['img'])) @unlink($GLOBALS['upDir'] . '/' . $rec['img']);
        $rec['img'] = '';
    }
    if (!empty($body['avatarData'])) {
        $fn = save_data_img($body['avatarData'], $GLOBALS['upDir'], 'g' . ($id > 0 ? $id : 'n') . '_av_');
        if ($fn === null) err('头像图片无效或超过 2.5MB，请重试');
        if (!empty($rec['avatar']) && is_file($GLOBALS['upDir'] . '/' . $rec['avatar'])) @unlink($GLOBALS['upDir'] . '/' . $rec['avatar']);
        $rec['avatar'] = $fn;
    } elseif (!empty($body['clearAvatar'])) {
        if (!empty($rec['avatar']) && is_file($GLOBALS['upDir'] . '/' . $rec['avatar'])) @unlink($GLOBALS['upDir'] . '/' . $rec['avatar']);
        $rec['avatar'] = '';
    }

    if ($idx >= 0) {
        $cfg['list'][$idx] = $rec;
        $msg = '礼品赞助已更新';
    } else {
        $cfg['seq'] = (int)($cfg['seq'] ?? 0) + 1;
        $rec['id'] = (int)$cfg['seq'];
        $cfg['list'][] = $rec;
        $msg = '礼品赞助已添加';
    }
    if (!save_sponsor($cfg)) err('保存失败，请检查 data/ 写权限', 500);
    ok(['message' => $msg, 'id' => $idx >= 0 ? $id : (int)$rec['id']]);
}

/* ---------- 删除礼品赞助（主办方） ---------- */
if ($action === 'admin_sponsor_item_del' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $id = (int)($body['id'] ?? 0);
    $cfg = load_sponsor();
    foreach ($cfg['list'] as $i => $f) {
        if ((int)$f['id'] !== $id || ($f['type'] ?? '') !== 'item') continue;
        foreach (['img', 'avatar'] as $k) {
            if (!empty($f[$k]) && is_file($GLOBALS['upDir'] . '/' . $f[$k])) @unlink($GLOBALS['upDir'] . '/' . $f[$k]);
        }
        array_splice($cfg['list'], $i, 1);
        if (!save_sponsor($cfg)) err('保存失败，请检查 data/ 写权限', 500);
        ok(['message' => '礼品赞助已删除']);
    }
    err('礼品赞助记录不存在');
}

/* ---------- 战绩/凭证截图访问（本场选手或主办方；赞助凭证仅本人/主办方可见） ---------- */
if ($action === 'media' && $method === 'GET') {
    $file = (string)($_GET['file'] ?? '');
    $uid = logged_uid();
    if (!preg_match('/^[A-Za-z0-9_\-\.]+$/', $file)) err('非法文件名');
    $m = load_matches();
    $allowed = false;
    if (strpos($file, 'sp_') === 0) {
        $sp = load_sponsor();
        foreach ($sp['list'] as $f) {
            if (isset($f['shot']) && $f['shot'] === $file) {
                if (is_admin() || ($uid !== null && (int)$f['uid'] === (int)$uid)) $allowed = true;
                break;
            }
        }
    }
    if (!$allowed) foreach ($m['list'] as $x) {
        foreach (['A' => $x['reportA'], 'B' => $x['reportB']] as $slot => $rpt) {
            if (is_array($rpt) && in_array($file, $rpt['shots'], true)) {
                $puid = $slot === 'A' ? (int)$x['playerA'] : (int)$x['playerB'];
                if (is_admin() || $uid === $puid ||
                    ($x['playerA'] !== null && (int)$x['playerA'] === (int)$uid) ||
                    ($x['playerB'] !== null && (int)$x['playerB'] === (int)$uid)) {
                    $allowed = true;
                }
            }
        }
    }
    if (!$allowed) err('无权查看该文件', 403);
    $path = $GLOBALS['upDir'] . '/' . $file;
    $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
    serve_media_file($path, $ext);
}

/* ================= 主办方接口 ================= */

/* ---------- 主办方全量数据 ---------- */
if ($action === 'admin_state' && $method === 'GET') {
    need_admin();
    $ev = load_event();
    maybe_sync_like($ev);
    $ev = load_event();
    $users = load_users();
    $players = load_players();
    $m = load_matches();
    $umap = users_map($users);

    $spCfg = load_sponsor();
    $sponsorsAll = load_sponsors();
    $spFlows = [];
    $spTotal = 0.0;
    foreach (array_reverse($spCfg['list']) as $f) {
        $fu = isset($umap[(int)$f['uid']]) ? $umap[(int)$f['uid']] : null;
        $spFlows[] = [
            'id' => (int)$f['id'],
            'uid' => (int)$f['uid'],
            'type' => ($f['type'] ?? 'money') === 'item' ? 'item' : 'money',
            'nick' => $fu ? display_name($fu) : '选手#' . $f['uid'],
            'name' => $fu ? $fu['u'] : '',
            'sponsorName' => $f['sponsorName'] ?? '',
            'itemName' => $f['itemName'] ?? '',
            'itemDesc' => $f['itemDesc'] ?? '',
            'qty' => (int)($f['qty'] ?? 1),
            'img' => $f['img'] ?? '',
            'avatar' => $f['avatar'] ?? '',
            'recipientName' => $f['recipientName'] ?? '',
            'method' => $f['method'] ?? '',
            'methodLabel' => method_label($f['method'] ?? ''),
            'amount' => $f['amount'] ?? null,
            'note' => $f['note'] ?? '',
            'secret' => $f['secret'] ?? '',
            'anon' => !empty($f['anon']),
            'status' => $f['status'],
            'time' => $f['time'],
            'confirmedAt' => $f['confirmedAt'] ?? '',
        ];
        if (($f['type'] ?? 'money') !== 'item' && $f['status'] === 'confirmed') $spTotal += (float)($f['amount'] ?? 0);
    }

    $list = [];
    /* 同一战网 ID 的重复报名分组（一个人两个号都报名 → 抽签会被当成两个人）。
       含已作废的行，便于后台区分「保留参赛 / 重复将作废」，并支持改选保留哪个账号。 */
    $dupGroups  = dup_bt_groups($players, $umap);
    $dupKeep    = [];   // 战网ID键 => 保留参赛的 uid
    $dupDone    = [];   // 战网ID键 => 是否已处理过（组内已有作废行）
    $dupName    = [];   // 战网ID键 => 保留账号的用户名（用于提示）
    foreach ($dupGroups as $g) {
        $k = bt_key($g['bt']);
        $dupKeep[$k] = (int)$g['keepUid'];
        $dupDone[$k] = !empty($g['processed']);
        foreach ($g['rows'] as $x1) {
            if ((int)$x1['uid'] === (int)$g['keepUid']) $dupName[$k] = $x1['name'];
        }
    }
    foreach ($players['list'] as $r) {
        $u  = isset($umap[(int)$r['uid']]) ? $umap[(int)$r['uid']] : null;
        $bk = bt_key($r['battletag'] ?? '');
        $keepUid = isset($dupKeep[$bk]) ? $dupKeep[$bk] : 0;
        $list[] = [
            'uid' => (int)$r['uid'],
            'name' => $u ? $u['u'] : '?',
            'nick' => $u ? display_name($u) : '?',
            'battletag' => $r['battletag'], 'server' => $r['server'],
            'contact' => $r['contact'], 'note' => $r['note'],
            'status' => $r['status'], 'reason' => $r['reason'] ?? '', 'time' => $r['time'],
            'approvedAt' => $r['approvedAt'] ?? '',
            'slot' => slot_of($r),
            'outReason' => (string)($r['outReason'] ?? ''),
            'outAt' => (string)($r['outAt'] ?? ''),
            'team' => strtoupper(trim((string)($r['team'] ?? ''))),   // 阵营战 / 战队赛所属战队（A / B）
            'btKey' => $bk,
            /* 同一战网 ID 报了不止一次：抽签时只会算一个人（后台据此标出谁保留、谁作废） */
            'dupBt'        => ($bk !== '' && $keepUid > 0),
            'dupKeepUid'   => $keepUid,                                        // 该战网 ID 保留参赛的账号
            'dupKeepName'  => isset($dupName[$bk]) ? $dupName[$bk] : '',
            'dupWillDrop'  => ($keepUid > 0 && (int)$r['uid'] !== $keepUid),   // 本条是重复项（将被作废）
            'dupProcessed' => ($bk !== '' && !empty($dupDone[$bk])),           // 该组已处理过（已有作废行）
            'card'         => card_of($r),                                     // 选手介绍卡（含审核状态 / 驳回原因）
        ];
    }
    // 统计
    $pending = count(array_filter($list, function ($r) { return $r['status'] === 'pending'; }));
    $approved = count(array_filter($list, function ($r) { return $r['status'] === 'approved'; }));
    $rejected = count(array_filter($list, function ($r) { return $r['status'] === 'rejected'; }));
    $ms = $m['list'];
    $disputed = count(array_filter($ms, function ($x) { return $x['status'] === 'disputed'; }));
    $confirmed = count(array_filter($ms, function ($x) { return $x['status'] === 'confirmed'; }));
    $pendingMatches = count(array_filter($ms, function ($x) { return $x['status'] === 'pending'; }));

    respond([
        'ok' => true,
        'slug' => req_event_slug(),
        /* 站点级「同战队规避」当前状态（默认关闭）：供赛事设置页提示 + 一键跳转 */
        'clan' => (function () {
            $c = load_clan();
            return ['enabled' => !empty($c['enabled']), 'count' => count($c['names']), 'aliasCount' => count($c['aliases'])];
        })(),
        'event' => [
            'name' => $ev['name'], 'subtitle' => $ev['subtitle'], 'organizer' => $ev['organizer'],
            'contact' => $ev['contact'], 'notice' => $ev['notice'],
            'place' => (string)$ev['place'],
            'schedule' => $ev['schedule'] ?? '', 'kickoff' => $ev['kickoff'] ?? '',
            'intro' => $ev['intro'], 'rules' => $ev['rules'],
            'promos' => promos_view($ev),
            'casters' => casters_view($ev),
            'bestOf' => $ev['bestOf'], 'firstTo' => first_to($ev),
            'bestOfs' => $ev['bestOfs'], 'bestOfText' => best_of_text($ev),
            'deckRule' => $ev['deckRule'], 'deckRuleName' => deck_rule_label($ev['deckRule']),
            'deckRuleDesc' => deck_rule_desc($ev),
            'deckCount' => (int)$ev['deckCount'],
            'banEnabled' => ban_enabled($ev),
            'banStartRound' => ban_start_round($ev),
            'rounds' => rounds_list($ev),
            'roundsBrief' => rounds_brief($ev),
            'roundSegs' => rounds_list($ev) ? round_segments($ev) : [],
            'roundtable' => rt_cfg($ev),
            'regLimit' => (int)$ev['regLimit'],
            'regUsed' => reg_used_count($players),
            'subLimit' => sub_limit($ev),
            'subUsed' => sub_used_count($players),
            'regOpen' => reg_is_open($ev), 'autoApprove' => !empty($ev['autoApprove']),
            'regDeadline' => $ev['regDeadline'], 'regDeadlineNote' => $ev['regDeadlineNote'],
            /* 内部报名密码：后台只看状态与提示，不回传哈希 */
            'regPassSet' => !empty($ev['regPass']),
            'regPassHint' => (string)($ev['regPassHint'] ?? ''),
            'regOpenAt' => $ev['regOpenAt'] ?? '',
            'groups' => $ev['groups'] ?? [],
            'stage' => $ev['stage'], 'round' => (int)$ev['round'],
            'format' => $ev['format'], 'gfReset' => !empty($ev['gfReset']),
            /* 分段赛制（mixed）：后台回填前段 / 后段赛制与转换人数 */
            'staged' => mixed_cfg($ev),
            'runtimeFormat' => (string)($m['meta']['format'] ?? ($ev['format'] ?? 'single')),
            /* 双战队阵营战：后台要回填两队队名（赛事设置里）并据此判断该走阵营战入口还是普通生成对阵 */
            'vsTeams' => vs_teams_view($ev), 'teamMode' => !empty($ev['teamMode']),
            'reportMode' => $ev['reportMode'] ?? 'winner',
            'cardScope' => $ev['cardScope'] ?? 'all',       // 选手介绍展示范围：all / final8 / final4
            'cardEnabled' => !empty($ev['cardEnabled']),      // 选手卡开关（按赛事）
            'champion' => $ev['champion'], 'updated' => $ev['updated'],
        ],
        'summary' => ['players' => count($list), 'pending' => $pending, 'approved' => $approved, 'rejected' => $rejected,
                      'matches' => count($ms), 'disputed' => $disputed, 'confirmed' => $confirmed, 'pendingMatches' => $pendingMatches],
        'players' => $list,
        /* 同一战网 ID 的重复报名分组：后台据此展示「保留谁 / 作废谁」，并可改选保留账号 */
        'dupGroups' => $dupGroups,
        'matches' => build_admin_matches($m, $umap, $players, $ev),
        'roundStats' => (function () use ($m) {
            $stats = [];
            if (empty($m['list'])) return $stats;
            $byRound = [];
            foreach ($m['list'] as $x) $byRound[(int)$x['round']][] = $x;
            ksort($byRound);
            foreach ($byRound as $r => $ms2) {
                $done = count(array_filter($ms2, function ($x) { return in_array($x['status'], ['confirmed', 'bye'], true); }));
                $label = (isset($ms2[0]['label']) && $ms2[0]['label'] !== '') ? $ms2[0]['label'] : round_label($r, (int)$m['meta']['rounds']);
                $stats[] = ['round' => $r, 'total' => count($ms2), 'done' => $done, 'label' => $label];
            }
            return $stats;
        })(),
        'roundsTotal' => (int)($m['meta']['rounds'] ?? 0),
        /* 圆桌赛分桌排阵草稿（仅草稿存在时有值）：后台据此渲染「预览 → 手调 → 发布」面板 */
        'rtDraft' => rt_draft_view($m, $ev),
        'sponsorCfg' => [
            'open' => (bool)$spCfg['open'],
            'notice' => $spCfg['notice'],
            'min' => (float)$spCfg['min'],
            'wallOpen' => (bool)$spCfg['wallOpen'],
            'showNote' => (bool)$spCfg['showNote'],
            'recipients' => array_map('intval', (array)$spCfg['recipients']),
        ],
        'sponsorRecipients' => $sponsorsAll['list'],
        'sponsorFlows' => $spFlows,
        'sponsorTotal' => round($spTotal, 2),
        'streams' => load_streams()['list'],
        'bounty' => bounty_view($ev, $players, $m, $umap),
        'payoutRequests' => payout_requests_view($umap),
    ]);
}

/* ---------- 保存前影响评估（仅内存比较，不写盘） ---------- */
function rule_mode_label($v) {
    return $v === 'conquest' ? '征服' : ($v === 'kof' ? 'KOF' : ($v === 'free' ? '常规BO' : '沿用全局'));
}

/** 某轮赛制变化的具体描述，如「模式 征服 → KOF、职业数 4 → 3」 */
function rule_change_text($ev, $ne, $round) {
    $d = [];
    $ra = round_rule($ev, $round);
    $rb = round_rule($ne, $round);
    if ($ra !== $rb) $d[] = '模式 ' . rule_mode_label($ra) . ' → ' . rule_mode_label($rb);
    $ca = (int)round_class_count($ev, $round);
    $cb = (int)round_class_count($ne, $round);
    if ($ca !== $cb) $d[] = '职业数 ' . $ca . ' → ' . $cb;
    $ba = (int)round_best_of($ev, $round);
    $bb = (int)round_best_of($ne, $round);
    if ($ba !== $bb) $d[] = 'BO' . $ba . ' → BO' . $bb;
    $ua = (bool)round_ban_enabled($ev, $round);
    $ub = (bool)round_ban_enabled($ne, $round);
    if ($ua !== $ub) $d[] = '职业Ban ' . ($ua ? '开' : '关') . ' → ' . ($ub ? '开' : '关');
    return $d ? implode('、', $d) : '赛制配置';
}

/** 轮次列表压缩为「第1~2轮、第5轮」样式的文本 */
function rule_range_text($arr) {
    sort($arr);
    $parts = [];
    $i = 0;
    $n = count($arr);
    while ($i < $n) {
        $j = $i;
        while ($j + 1 < $n && $arr[$j + 1] === $arr[$j] + 1) $j++;
        $parts[] = ($arr[$i] === $arr[$j]) ? ('第' . $arr[$i] . '轮') : ('第' . $arr[$i] . '~' . $arr[$j] . '轮');
        $i = $j + 1;
    }
    return implode('、', $parts);
}

if ($action === 'event_rule_preview' && $method === 'POST') {
    need_admin();
    $body = req_json_body('赛事设置提交内容');
    $ev = load_event();
    $ne = $ev;   // 值拷贝副本：只用于比较，绝不写盘
    if (array_key_exists('bestOf', $body)) {
        $b = (int)$body['bestOf'];
        if (in_array($b, [1, 3, 5, 7], true)) $ne['bestOf'] = $b;
    }
    if (array_key_exists('bestOfs', $body)) {
        $ok = [];
        if (is_array($body['bestOfs'])) {
            foreach (array_slice($body['bestOfs'], 0, 12) as $b) {
                $b = (int)$b;
                if (in_array($b, [1, 3, 5, 7], true)) $ok[] = $b;
            }
        }
        $ne['bestOfs'] = $ok;
    }
    if (array_key_exists('deckRule', $body)) {
        $dr = clean_str($body['deckRule'], 12);
        if (in_array($dr, ['free', 'conquest', 'kof'], true)) $ne['deckRule'] = $dr;
    }
    if (array_key_exists('deckCount', $body)) $ne['deckCount'] = max(1, min(6, (int)$body['deckCount']));
    if (array_key_exists('banEnabled', $body)) $ne['banEnabled'] = !empty($body['banEnabled']);
    if (array_key_exists('banStartRound', $body)) $ne['banStartRound'] = max(1, min(16, (int)$body['banStartRound']));
    if (array_key_exists('rounds', $body)) $ne['rounds'] = normalize_rounds($body['rounds']);
    if (array_key_exists('format', $body)) {
        $f = clean_str($body['format'], 16);   // 长度上限须 ≥ roundtable(10)，否则被截断后静默失效
        if (in_array($f, ['single', 'double', 'grouped', 'roundtable', 'mixed'], true)) {
            $ne['format'] = $f;
            if (in_array($f, ['double', 'grouped', 'roundtable'], true)) { $ne['rounds'] = []; $ne['bestOfs'] = []; } // 双败/分组/圆桌赛统一使用各自赛段赛制
        }
    }
    if (array_key_exists('gfReset', $body)) $ne['gfReset'] = !empty($body['gfReset']);

    $out = [
        'risk' => 'none',           // none / info / high
        'lines' => [],              // 提示文案（每行一条影响说明）
        'stage' => (string)($ev['stage'] ?? 'signup'),
        'cur' => (int)($ev['round'] ?? 0),
    ];

    // 尚无对阵 / 仍处报名阶段：改动只影响将来生成的对阵，无风险
    $m = load_matches();
    $total = (int)($m['meta']['rounds'] ?? 0);
    if (!empty($m['list']) && $total < 1) {
        foreach ($m['list'] as $x) $total = max($total, (int)$x['round']);
    }
    if ($out['stage'] === 'signup' || empty($m['list']) || $total < 1) ok($out);

    $cur = max(1, $out['cur']);
    $isFinished = $out['stage'] === 'finished';

    // 逐轮比较“实际生效的赛制”（模式 / 职业数 / BO / Ban），找出会变化的轮
    $changed = [];
    for ($r = 1; $r <= $total; $r++) {
        $sigOld = [round_rule($ev, $r), round_class_count($ev, $r), round_best_of($ev, $r), round_ban_enabled($ev, $r)];
        $sigNew = [round_rule($ne, $r), round_class_count($ne, $r), round_best_of($ne, $r), round_ban_enabled($ne, $r)];
        if ($sigOld !== $sigNew) $changed[] = $r;
    }
    if (!$changed) ok($out);

    // 当前轮中仍未出结果的场次数（用于判断“进行中轮次”被改动的高危程度）
    $unsettled = 0;
    foreach ($m['list'] as $x) {
        if ((int)$x['round'] === $cur && in_array((string)($x['status'] ?? ''), ['pending', 'disputed'], true)) $unsettled++;
    }

    $high = []; $past = []; $future = [];
    foreach ($changed as $r) {
        if ($isFinished || $r < $cur) $past[] = $r;                 // 已打完，仅影响标注
        elseif ($r === $cur && $unsettled > 0) $high[] = $r;        // 正在进行且有未决场次
        elseif ($r === $cur) $past[] = $r;                          // 该轮已全部出结果，等同历史
        else $future[] = $r;                                        // 尚未开打
    }

    $lines = [];
    $risk = 'info';
    if ($high) {
        $risk = 'high';
        foreach ($high as $r) {
            $lines[] = '第 ' . $r . ' 轮正在进行（还有 ' . $unsettled . ' 场未出结果），本轮赛制将改为：'
                . rule_change_text($ev, $ne, $r) . '。正在打 / 待上报的场次会立即按新口径判定，可能导致比分收场不一致，请确认该轮场次不受影响';
        }
    }
    if ($past) {
        $lines[] = rule_range_text($past) . ' 已结束：修改只会改变页面上的赛制标注，不会改动已锁定的成绩';
    }
    if ($future) {
        $lines[] = '从' . rule_range_text($future) . '开始（尚未开打）将直接按修改后的规则进行';
    }
    $out['risk'] = $risk;
    $out['lines'] = $lines;
    ok($out);
}

/* ---------- 保存赛事设置 ---------- */
if ($action === 'event_save' && $method === 'POST') {
    need_admin();
    $body = req_json_body('赛事设置提交内容');
    $ev = load_event();
    foreach (['name', 'subtitle', 'organizer', 'contact', 'place', 'notice', 'schedule', 'kickoff', 'intro', 'rules'] as $k) {
        if (array_key_exists($k, $body)) $ev[$k] = clean_str($body[$k], $k === 'rules' || $k === 'intro' ? 20000 : 500);
    }
    if (array_key_exists('regDeadline', $body)) $ev['regDeadline'] = clean_str($body['regDeadline'], 30);
    if (array_key_exists('regDeadlineNote', $body)) $ev['regDeadlineNote'] = clean_str($body['regDeadlineNote'], 500);
    if (array_key_exists('regOpen', $body)) $ev['regOpen'] = !empty($body['regOpen']);
    if (array_key_exists('regOpenAt', $body)) $ev['regOpenAt'] = clean_str($body['regOpenAt'], 30);
    /* 内部报名密码：只有传了非空值才更新（后台不回显、接口不回传哈希）；regPassClear=1 表示清除 */
    if (!empty($body['regPassClear'])) {
        $ev['regPass'] = '';
    } elseif (array_key_exists('regPass', $body) && trim((string)$body['regPass']) !== '') {
        $pw = trim((string)$body['regPass']);
        if (mb_strlen($pw) < 2 || mb_strlen($pw) > 40) err('报名密码长度需为 2 - 40 位');
        $ev['regPass'] = password_hash($pw, PASSWORD_BCRYPT);
    }
    if (array_key_exists('regPassHint', $body)) $ev['regPassHint'] = clean_str($body['regPassHint'], 120);
    if (array_key_exists('autoApprove', $body)) $ev['autoApprove'] = !empty($body['autoApprove']);
    if (array_key_exists('regLimit', $body)) {
        $ev['regLimit'] = max(0, min(2048, (int)$body['regLimit']));
    }
    if (array_key_exists('subLimit', $body)) {
        $ev['subLimit'] = max(0, min(64, (int)$body['subLimit']));
    }
    if (array_key_exists('bestOf', $body)) {
        $bo = (int)$body['bestOf'];
        if (in_array($bo, [1, 3, 5, 7], true)) $ev['bestOf'] = $bo;
    }
    if (array_key_exists('bestOfs', $body)) {
        $ok = [];
        if (is_array($body['bestOfs'])) {
            foreach (array_slice($body['bestOfs'], 0, 12) as $bo) {
                $bo = (int)$bo;
                if (in_array($bo, [1, 3, 5, 7], true)) $ok[] = $bo;
            }
        }
        $ev['bestOfs'] = $ok;
    }
    if (array_key_exists('deckRule', $body)) {
        $dr = clean_str($body['deckRule'], 12);
        if (in_array($dr, ['free', 'conquest', 'kof'], true)) $ev['deckRule'] = $dr;
    }
    if (array_key_exists('deckCount', $body)) {
        $ev['deckCount'] = max(1, min(6, (int)$body['deckCount']));
    }
    if (array_key_exists('banEnabled', $body)) $ev['banEnabled'] = !empty($body['banEnabled']);
    if (array_key_exists('banStartRound', $body)) {
        $ev['banStartRound'] = max(1, min(16, (int)$body['banStartRound']));
    }
    if (array_key_exists('rounds', $body)) {
        $ev['rounds'] = normalize_rounds($body['rounds']);
    }
    if (array_key_exists('format', $body)) {
    /* 注意：clean_str 的长度上限必须 ≥ 最长取值（roundtable = 10 字符），
       否则会被截断成 roundtab → 落到白名单外 → 静默变回 single（历史 bug） */
    $f = clean_str($body['format'], 16);
    if (!in_array($f, ['single', 'double', 'grouped', 'roundtable', 'mixed', 'vsroll'], true)) {
        err('赛制参数无效（' . $f . '），请刷新后台页面重试');
    }
    $curFmt = (string)($ev['format'] ?? 'single');
    if ($f !== $curFmt) {
        /* 单败 ⇄ 分段赛：前段结构完全一致（都是单败淘汰），已有对阵可直接沿用、无需重置 */
        $compat = in_array($f, ['single', 'mixed'], true) && in_array($curFmt, ['single', 'mixed'], true);
        $mm = load_matches();
        if (!empty($mm['list']) && !$compat) err('已有对阵数据，请先「重置赛事」清空后再切换赛制');
        $ev['format'] = $f;
        if (in_array($f, ['double', 'grouped', 'roundtable', 'mixed', 'vsroll'], true)) { $ev['rounds'] = []; $ev['bestOfs'] = []; } // 这些赛制统一使用「赛段赛制」，不用分轮表
    }
    }
    /* 分段赛制（前段单败 → 指定人数起双败）：单/后段赛制与转换人数 */
    if (array_key_exists('staged', $body) && is_array($body['staged'])) {
    $c = mixed_cfg(['staged' => $body['staged']]);
    $ev['staged'] = $c;
    /* 已有对阵时也要把运行态配置同步进 matches.json：
       · 切到分段赛制 → 写入 meta.staged，前段继续按单败打、打到门槛自动转双败
       · 切回单败 → 清掉 meta.staged，取消自动转换 */
    $mm2 = load_matches();
    if (!empty($mm2['list'])) {
        if (($ev['format'] ?? '') === 'mixed') {
            $mm2['meta']['staged'] = $c;
            if (empty($mm2['meta']['format'])) $mm2['meta']['format'] = 'single';
        } elseif (isset($mm2['meta']['staged'])) {
            unset($mm2['meta']['staged']);
        }
        json_write($GLOBALS['matchesFile'], $mm2);
        }
        }
        /* 分段赛制：全局赛制跟随「当前阶段」——前段进行中就用前段配置（转入双败时 mixed_to_double 会自动切到后段） */
        if (($ev['format'] ?? '') === 'mixed') {
        $cst = mixed_cfg($ev);
        $ev['deckRule']      = (string)$cst['pre']['mode'];
        $ev['deckCount']     = (int)$cst['pre']['cc'];
        $ev['bestOf']        = (int)$cst['pre']['bo'];
        $ev['banEnabled']    = !empty($cst['pre']['ban']);
        $ev['banStartRound'] = 1;
        $ev['rounds']        = [];
        $ev['bestOfs']       = [];
        }
    /* 圆桌赛制配置：预选赛段 / 桌数 / 每桌人数 / 每桌出线人数 / 圆桌段与出线赛段的赛制 */
    if (array_key_exists('roundtable', $body) && is_array($body['roundtable'])) {
        $c  = $body['roundtable'];
        $rt = is_array($ev['roundtable'] ?? null) ? $ev['roundtable'] : [];
        $rt['tables']   = max(0, min(8, (int)($c['tables'] ?? 4)));
        $rt['perTable'] = max(2, min(16, (int)($c['perTable'] ?? 8)));
        $rt['qualify']  = ((int)($c['qualify'] ?? 2) === 1) ? 1 : 2;
        $gRule = ['mode' => (string)($ev['deckRule'] ?? 'conquest'), 'cc' => (int)($ev['deckCount'] ?? 2),
                  'bo' => (int)($ev['bestOf'] ?? 3), 'ban' => false];
        $rt['table'] = rt_rule_norm($c['table'] ?? [], $gRule);
        $rt['final'] = rt_rule_norm($c['final'] ?? [], $gRule);
        /* 预选赛段：开启后按报名人数自动取 2 的幂作签位，打到 toSize 人再进圆桌 */
        $pc = is_array($c['prelim'] ?? null) ? $c['prelim'] : [];
        $oldPrelim = is_array($rt['prelim'] ?? null) ? $rt['prelim'] : [];
        $rt['prelim'] = [
            'enabled' => !empty($pc['enabled']),
            'toSize'  => max(2, min(256, (int)($pc['toSize'] ?? ($oldPrelim['toSize'] ?? 32)))),
            'rule'    => rt_rule_norm($pc['rule'] ?? ($oldPrelim['rule'] ?? []), $gRule),
        ];
        $ev['roundtable'] = $rt;
    }
    /* 两队阵营（阵营战 / 战队全交叉赛共用）：传两支齐全的队名即启用；两队都留空则关闭 */
    if (array_key_exists('vsTeams', $body) && is_array($body['vsTeams'])) {
        $old = vs_teams_view($ev);
        $clean = [];
        foreach (array_slice($body['vsTeams'], 0, 2) as $i => $x) {
            if (!is_array($x)) continue;
            $name = clean_str($x['name'] ?? '', 20);
            if ($name === '') continue;
            $clean[] = [
                'key'    => ($i === 0) ? 'A' : 'B',
                'name'   => $name,
                'logo'   => clean_str($x['logo'] ?? ($old[$i]['logo'] ?? ''), 200),      // 前端未提供时沿用原队标
                'slogan' => clean_str($x['slogan'] ?? ($old[$i]['slogan'] ?? ''), 40),
            ];
        }
        if (count($clean) === 2) {
            $ev['vsTeams']  = $clean;
            $ev['teamMode'] = true;
        } else {
            unset($ev['vsTeams']);
            $ev['teamMode'] = false;
        }
    }
    if (array_key_exists('vsRoll', $body) && is_array($body['vsRoll'])) {
        $ev['vsRoll'] = vsroll_cfg(['vsRoll' => $body['vsRoll']]);
    }
    if (array_key_exists('payout', $body) && is_array($body['payout'])) {
        $ev['payout'] = payout_norm(array_merge(payout_norm($ev['payout'] ?? []), $body['payout']));
    }
    if (array_key_exists('gfReset', $body)) $ev['gfReset'] = !empty($body['gfReset']);
    if (array_key_exists('reportMode', $body)) {
        $rm = clean_str($body['reportMode'], 8);
        if (in_array($rm, ['both', 'winner'], true)) $ev['reportMode'] = $rm;
    }
    /* 选手介绍卡展示范围：全部 / 只八强 / 只四强 */
    if (array_key_exists('cardScope', $body)) {
        $cs = clean_str($body['cardScope'], 8);
        if (in_array($cs, ['all', 'final8', 'final4'], true)) $ev['cardScope'] = $cs;
    }
    /* 选手卡开关（按赛事）：打开后选手端才有「我的选手卡」提交与「选手介绍」展示 */
    if (array_key_exists('cardEnabled', $body)) $ev['cardEnabled'] = !empty($body['cardEnabled']);
    if (array_key_exists('bounty', $body) && is_array($body['bounty'])) {
        $nb = array_merge(load_bounty($ev), $body['bounty']);
        $nb['enabled'] = !empty($nb['enabled']);
        $nb['likeAsPool'] = !empty($nb['likeAsPool']);
        $nb['likeAuto'] = !empty($nb['likeAuto']);
        $nb['perEntry'] = max(0, (float)$nb['perEntry']);
        $nb['extra'] = max(0, (float)$nb['extra']);
        $nb['likeCount'] = max(0, (int)$nb['likeCount']);
        $nb['likeUrl'] = clean_str($nb['likeUrl'] ?? '', 300);
        $nb['mode'] = ($nb['mode'] ?? 'steal') === 'fixed' ? 'fixed' : 'steal';
        $nb['winTakePct'] = max(0, min(100, (int)($nb['winTakePct'] ?? 80)));
        $nb['minPayout'] = max(0, (float)($nb['minPayout'] ?? 5));
        $nb['quitKeepPct'] = max(0, min(100, (int)($nb['quitKeepPct'] ?? 0)));
        $nb['perWin'] = max(0, (float)($nb['perWin'] ?? 0));
        $nb['initBounty'] = max(0, (float)($nb['initBounty'] ?? 0));
        unset($nb['loserKeepPct']);
        $ev['bounty'] = $nb;
    }
    // 双败 / 分组赛 / 圆桌赛 / 战队全交叉赛：分轮配置 / 分轮BO 一律清空（含单败切换后再保存等场景）
    if (in_array($ev['format'] ?? 'single', ['double', 'grouped', 'roundtable', 'mixed', 'vsroll'], true)) { $ev['rounds'] = []; $ev['bestOfs'] = []; }
    /* 赛事交流群：微信群 / QQ 群各可填一条。
     * 二维码截图（qr）支持三种写法：
     *   · 新上传的 dataURL（data:image/...）→ 存进本场 uploads/ 目录，只把文件名记进 event.json；
     *   · 已存在的文件名（上次保存回传的）→ 原样保留；
     *   · 图片地址（images/xx.png、/xxx.png、https://…）→ 直接当 URL 用，方便复用静态图。
     * 换图 / 删群时，不再被引用的旧截图会被自动清理。 */
    if (array_key_exists('groups', $body) && is_array($body['groups'])) {
        $oldGroups = (isset($ev['groups']) && is_array($ev['groups'])) ? $ev['groups'] : [];
        $groups = [];
        foreach (array_slice($body['groups'], 0, 4) as $g) {
            if (!is_array($g)) continue;
            $type = clean_str($g['type'] ?? '', 8);
            if (!in_array($type, ['wx', 'qq'], true)) continue;
            $name = clean_str($g['name'] ?? '', 40);
            $id   = clean_str($g['id'] ?? '', 60);
            $qr   = trim((string)($g['qr'] ?? ''));
            if (!empty($g['clearQr'])) {
                $qr = '';
            } elseif (strpos($qr, 'data:image/') === 0) {
                /* 解码与落盘分开报错，避免"目录不可写"被误报成"图片无效" */
                $img = decode_shot($qr);
                if ($img === null) err('群二维码图片无法识别或超过 2.5MB（仅支持 PNG / JPG / WebP），请压缩后重试');
                if (!is_dir($GLOBALS['upDir']) && !@mkdir($GLOBALS['upDir'], 0775, true)) {
                    err('群二维码保存失败：赛事 uploads 目录不存在且无法创建，请检查 data/events 目录写权限', 500);
                }
                $fn = 'grp' . date('YmdHis') . '_' . substr(bin2hex(random_bytes(3)), 0, 6) . '.' . $img['ext'];
                if (!@file_put_contents($GLOBALS['upDir'] . '/' . $fn, $img['bin'])) {
                    err('群二维码保存失败：' . $GLOBALS['upDir'] . ' 目录不可写（宝塔里请把该 uploads 目录的属主/权限设为可写）后重试', 500);
                }
                $qr = $fn;
            } elseif ($qr !== '' && !preg_match('#^(https?://|/|images/|img/)#i', $qr)) {
                $qr = preg_match('/^[A-Za-z0-9_\-\.]+$/', $qr) ? $qr : '';   // 非法文件名直接忽略
            }
            if ($name === '' && $id === '' && $qr === '') continue;
            $groups[] = ['type' => $type, 'name' => $name, 'id' => $id, 'qr' => $qr];
        }
        /* 清理不再被引用的旧截图（换图 / 删群都不留垃圾文件） */
        $keep = [];
        foreach ($groups as $g) {
            if ($g['qr'] !== '' && !preg_match('#^(https?://|/|images/|img/)#i', $g['qr'])) $keep[$g['qr']] = true;
        }
        foreach ($oldGroups as $og) {
            $oq = (string)(is_array($og) ? ($og['qr'] ?? '') : '');
            if ($oq === '' || isset($keep[$oq]) || preg_match('#^(https?://|/|images/|img/)#i', $oq)) continue;
            $p = $GLOBALS['upDir'] . '/' . basename($oq);
            if (is_file($p)) @unlink($p);
        }
        $ev['groups'] = $groups;
    }
    $ev['updated'] = now_str();
    if ($ev['name'] === '') err('赛事名称不能为空');
    if (!save_event($ev)) err('保存失败，请检查赛事数据目录写权限', 500);
    ok(['message' => '赛事设置已保存']);
}

/* ---------- 报名审核 ---------- */
if ($action === 'admin_player_decide' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $uid = (int)($body['uid'] ?? 0);
    $okFlag = !empty($body['ok']);
    $reason = clean_str($body['reason'] ?? '', 200);
    $players = load_players();
    $idx = reg_by_uid_index($players, $uid);
    if ($idx < 0) err('找不到该报名记录');
    $players['list'][$idx]['status'] = $okFlag ? 'approved' : 'rejected';
    $players['list'][$idx]['reason'] = $okFlag ? '' : $reason;
    if ($okFlag) $players['list'][$idx]['approvedAt'] = now_str();
    if (!json_write($GLOBALS['playersFile'], $players)) err('写入失败', 500);
    ok(['message' => $okFlag ? '已通过该选手报名' : '已驳回该选手报名']);
}

/* ---------- 替补顶替正选（缺席换人）：替补转正选，正选标记弃赛，并同步替换已生成对阵中的选手 ---------- */
if ($action === 'admin_sub_promote' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $subUid  = (int)($body['uid'] ?? 0);          // 替补
    $outUid  = (int)($body['replaceUid'] ?? 0);   // 被顶替的正选
    if ($subUid <= 0 || $outUid <= 0) err('请选择替补选手与要顶替的正选选手');
    if ($subUid === $outUid) err('替补与被顶替选手不能是同一人');

    $players = load_players();
    $si = reg_by_uid_index($players, $subUid);
    $oi = reg_by_uid_index($players, $outUid);
    if ($si < 0) err('找不到该替补选手的报名记录');
    if ($oi < 0) err('找不到被顶替的正选报名记录');
    if (slot_of($players['list'][$si]) !== 'sub') err('该选手不在替补席（只有替补可以顶替正选）');
    if (slot_of($players['list'][$oi]) !== 'main') err('被顶替的选手不在正选名单中');
    if (($players['list'][$si]['status'] ?? '') === 'rejected') err('该替补报名已被驳回，无法顶替');

    $now = now_str();
    // 替补 → 正选
    $players['list'][$si]['slot'] = 'main';
    $players['list'][$si]['status'] = 'approved';
    $players['list'][$si]['approvedAt'] = $now;
    $players['list'][$si]['promotedAt'] = $now;
    // 正选 → 弃赛（保留记录，供赛后查档；不再占正选名额）
    $players['list'][$oi]['slot'] = 'out';
    $players['list'][$oi]['outAt'] = $now;

    // 对阵已生成时：把未开打场次里的被顶替者换成替补（已出结果的场次保持原样）
    $m = load_matches();
    $swapped = 0;
    if (!empty($m['list'])) {
        foreach ($m['list'] as $k => $x) {
            if (in_array($x['status'], ['confirmed', 'bye'], true)) continue;   // 已出结果不改动
            $hit = false;
            if ($x['playerA'] !== null && (int)$x['playerA'] === $outUid) {
                $m['list'][$k]['playerA'] = $subUid;
                if (!empty($x['reportA'])) $m['list'][$k]['reportA'] = null;    // 原上报作废
                $hit = true;
            }
            if ($x['playerB'] !== null && (int)$x['playerB'] === $outUid) {
                $m['list'][$k]['playerB'] = $subUid;
                if (!empty($x['reportB'])) $m['list'][$k]['reportB'] = null;
                $hit = true;
            }
            if ($hit) {
                $swapped++;
                $m['list'][$k]['status'] = 'pending';
                $m['list'][$k]['scoreA'] = null;
                $m['list'][$k]['scoreB'] = null;
                $m['list'][$k]['winner'] = null;
                $m['list'][$k]['decided'] = '';
                if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
                $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'sub', 'text' => '替补顶替：选手#' . $outUid . ' → 选手#' . $subUid];
                $m['list'][$k]['updated'] = $now;
            }
        }
    }

    if (!json_write($GLOBALS['playersFile'], $players)) err('写入报名数据失败', 500);
    if ($swapped > 0 && !json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败', 500);

    $users = load_users();
    $umap = users_map($users);
    $nm = function ($u) use ($umap) { return isset($umap[$u]) ? display_name($umap[$u]) : ('选手#' . $u); };
    ok(['message' => '已用替补「' . $nm($subUid) . '」顶替正选「' . $nm($outUid) . '」'
        . ($swapped > 0 ? ('，并同步替换了 ' . $swapped . ' 场未开赛对阵') : '')]);
}

/* ---------- 一键剔除「重复报名」产生的对阵 ----------
 * 背景：同一个人用两个账号各报一次名（都填了同一个战网 ID），抽签后会被当成两个人、抽到两个不同对手。
 *   · 报名阶段：apply 会直接拦住重复战网 ID，approved_uids 抽签时也会按战网 ID 去重；
 *   · 本动作处理「对阵已经生成」的历史数据，与「替补顶替正选」同一套做法：
 *       淘汰赛（单败 / 双败 / 分组）—— 未出结果的场次里，把重复账号那一侧置空、判对手轮空晋级；
 *       战队全交叉赛 —— 直接删掉重复账号尚未开打的场次（净胜制下判负等于白送分，不公平）；
 *       已 confirmed / bye（有成绩）的场次一律不动，列入清单由主办方人工处理。
 *   被剔除的账号在报名表里标记为「已弃赛」（slot=out），记录保留供赛后查档、不再占正选名额。
 *   保留谁：默认见 regs_dedupe_by_bt（正选 > 替补 > 弃赛，同级先报名者优先）；
 *          也可由主办方在后台指定（body.keep = {战网 ID: 保留的 uid}）—— 这时会把已作废的账号
 *          重新纳入比较，因此同一个按钮也能「改选保留账号」：新保留账号接管原账号名下的场次
 *         （含已出结果的），原账号转为作废，赛程无需重新生成。
 *   作废原因会写进报名表的 outReason，选手端据此提示「用哪个账号继续参赛」，避免他误以为不能打了。
 */
if ($action === 'admin_dedupe_matches' && $method === 'POST') {
    need_admin();
    $ev      = load_event();
    $players = load_players();
    $body    = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    /* 主办方可指定该战网 ID 保留哪个账号（keep = {战网 ID: uid}）。
       指定后会把已作废的账号重新纳入比较 —— 因此同一个按钮也能用来「改选保留账号」。 */
    $prefer = [];
    if (isset($body['keep']) && is_array($body['keep'])) {
        foreach ($body['keep'] as $bt => $ku) {
            $k = bt_key((string)$bt);
            if ($k !== '' && (int)$ku > 0) $prefer[$k] = (int)$ku;
        }
    }

    $info = [];
    regs_dedupe_by_bt($players, $info, $prefer ? ['includeOut' => true, 'prefer' => $prefer] : []);
    if (!$info) err('本场没有检测到重复的战网 ID 报名（每个战网 ID 只有一条），无需处理');

    $umap0 = users_map(load_users());
    $nmOf  = function ($u) use ($umap0) { return isset($umap0[(int)$u]) ? display_name($umap0[(int)$u]) : ('选手#' . (int)$u); };

    $dropUids = [];
    $keepUids = [];
    $keepNameOf = [];       // 被作废的 uid => 保留参赛账号的昵称（写进作废原因，便于本人看懂）
    foreach ($info as $d) {
        $dropUids[] = (int)$d['uid'];
        $keepUids[] = (int)$d['keepUid'];
        $keepNameOf[(int)$d['uid']] = $nmOf($d['keepUid']);
    }
    /* 保险：同一个 uid 既在「剔除」又在「保留」名单里（异常数据：同一账号在报名表里有两行），
       这种情况一律不动他的场次 —— 宁可少处理，也不能把正常参赛选手的比赛全判掉。
       这类残留由主办方在「报名管理」里手工驳回多余的报名行。 */
    $dropUids = array_values(array_diff($dropUids, $keepUids));
    if (!$dropUids) err('检测到的重复项与保留项是同一个账号（报名表里有重复行），已跳过以免误判其比赛，请在「报名管理」里手工驳回多余的那条报名');
    $now = now_str();
    $fmt = $ev['format'] ?? 'single';

    /* 1) 报名表：重复账号标记为「已弃赛」；被改选回来的账号恢复「正选」 */
    $origSlot = [];                                   // 处理前的席位（判断这次是否为「改选」）
    foreach ($players['list'] as $r) $origSlot[(int)$r['uid']] = slot_of($r);
    $marked = 0; $restored = 0;
    foreach ($players['list'] as $i => $r) {
        $ru = (int)$r['uid'];
        if (in_array($ru, $keepUids, true) && slot_of($r) === 'out'
            && strpos((string)($r['outReason'] ?? ''), '重复报名') !== false) {
            $players['list'][$i]['slot']      = 'main';
            $players['list'][$i]['outReason'] = '';
            $players['list'][$i]['outAt']     = '';
            $restored++;
            continue;
        }
        if (!in_array($ru, $dropUids, true)) continue;
        if (slot_of($r) === 'out') continue;
        $players['list'][$i]['slot']     = 'out';
        $players['list'][$i]['outAt']    = $now;
        $players['list'][$i]['outReason'] = '重复报名：同一战网 ID 已由账号「'
            . (isset($keepNameOf[$ru]) ? $keepNameOf[$ru] : '另一账号') . '」参赛，本账号作废。'
            . '这不影响你本人参赛，请改用保留的账号登录查看赛程与上报成绩。';
        $marked++;
    }

    /* 2) 对阵：只改「未出结果」的场次 */
    $m = load_matches();
    $bye = 0; $removed = 0; $manual = []; $swapped = 0; $rolled = 0;

    /* 2a) 改选保留账号 / 补回签位：把要作废的账号名下的场次转记到保留账号名下
           （同一个人换用另一个号参赛，赛程无需重新生成；已出结果的场次一并转记，
            否则该选手的净胜/战绩会留在作废账号上，导致榜单缺人）。
           需要转记的两种情形：
             ① 改选：这次保留的账号在处理前是作废状态（= 主办方把它捡回来了），
                而即将作废的那个本来是正选/替补；
             ② 补签位：保留账号仍是有效报名、而且一场没输（没被淘汰），但签表里已经
                一场不剩 —— 先前被「作废本场 / 换人」清空，或抽签时被当成重复账号排除。
                这种情况如果只按「被剔除账号的场次判对手轮空晋级」处理，就会出现
                「人被保留、签位却被清空」的断层：上一轮还挂着作废账号、下一轮却是空签位
                （长歌杯 uid 41 / uid 90 就是这样从第 2 轮签表里消失的）。
           其余情况（保留账号签位正常、或已淘汰）仍按原逻辑：被剔除账号名下的场次一律
           算「多余签位」，判其对手轮空晋级。 */
    $soloFmt = ($fmt === 'single');                 // 只有单败淘汰做「签位接管」，其它赛制维持原行为
    $swap = [];
    foreach ($info as $d) {
        $ku   = (int)$d['keepUid'];
        $kOut = (isset($origSlot[$ku]) && $origSlot[$ku] === 'out');
        $kTake = (!$kOut && $soloFmt && !bracket_uid_eliminated($m, $ku));
        if (!$kOut && !$kTake) continue;            // 保留账号签位正常 / 已淘汰：无需转记
        $swap[(int)$d['uid']] = $ku;
    }
    if ($swap) {
        $toUids   = array_values(array_unique(array_values($swap)));
        $fromUids = array_values(array_unique(array_keys($swap)));   // 被判「重复报名」剔除的账号

        /* ① 先把此前被判出的「轮空」撤销、还给本人 ——
              必须在转记之前：下面判断「哪些场次属于多余签位」要靠最新的对阵状态。
              note 里既可能是保留账号（它自己先前被剔除过 → 直接还给本人），
              也可能是被剔除账号（它的场次先前被判给对手轮空 → 先还原，再由 ③ 转记给保留账号）。 */
        foreach ($m['list'] as $k => $x) {
            if (($x['status'] ?? '') !== 'bye') continue;
            $note = (string)($x['note'] ?? '');
            $hit  = 0;
            foreach (array_merge($toUids, $fromUids) as $ru) {
                if (strpos($note, '重复报名账号（uid ' . $ru . '）已剔除') !== false) { $hit = $ru; break; }
            }
            if (!$hit) continue;
            if ($x['playerA'] === null && $x['playerB'] !== null) $m['list'][$k]['playerA'] = $hit;
            elseif ($x['playerB'] === null && $x['playerA'] !== null) $m['list'][$k]['playerB'] = $hit;
            else continue;
            $m['list'][$k]['status']  = 'pending';
            $m['list'][$k]['winner']  = null;
            $m['list'][$k]['decided'] = '';
            $m['list'][$k]['note']    = '';
            if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
            $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'dedupe_rollback',
                'text' => '重复报名处理：恢复选手#' . $hit . ' 的该场对局（原判轮空已撤销）'];
            $m['list'][$k]['updated'] = $now;
            $rolled++;
        }

        /* ② 新账号已占用的「签位」（同一轮次 / 战队赛同一对手）：
              待作废账号的某场与之撞车 → 那是「多余签位」，作废而不是转记，
              否则同一个人会在同一轮冒出两场比赛。 */
        $occ = [];
        foreach ($m['list'] as $x) {
            $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
            $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
            if ($a > 0 && isset($swap[$a])) continue;          // 待作废账号的场次不算占用
            if ($b > 0 && isset($swap[$b])) continue;
            foreach ($toUids as $ru) {
                if ($a !== $ru && $b !== $ru) continue;
                $occ[$ru][match_slot_key($x, $fmt, $ru)] = 'M' . (int)$x['id'];
            }
        }

        /* ③ 逐场处理：不撞车 → 转记到新账号；撞车 → 作废（淘汰赛判对手轮空 / 战队赛删场） */
        foreach ($m['list'] as $k => $x) {
            $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
            $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
            $sa = ($a > 0 && isset($swap[$a])) ? $swap[$a] : 0;
            $sb = ($b > 0 && isset($swap[$b])) ? $swap[$b] : 0;
            if (!$sa && !$sb) continue;
            $na = $sa ? $sa : $a;
            $nb = $sb ? $sb : $b;
            $label = 'M' . (int)$x['id'];
            if ($na > 0 && $na === $nb) {                      // 换过来之后双方成了同一个账号
                $manual[] = $label . '（改选后双方为同一账号，请人工处理）';
                continue;
            }
            $toU = $sa ? $sa : $sb;                            // 本条场次将归到谁名下
            $key = match_slot_key($x, $fmt, $sa ? $a : $b);
            if (isset($occ[$toU][$key])) {                     // 撞车 = 多余签位
                if (in_array($x['status'], ['confirmed', 'bye'], true)) {
                    $manual[] = $label . '（与 ' . $occ[$toU][$key] . ' 属同一轮次且已有结果，请人工留一场）';
                    continue;
                }
                if ($fmt === 'vsroll') {
                    unset($m['list'][$k]);
                    $removed++;
                    continue;
                }
                $other = $sa ? $b : $a;
                $m['list'][$k]['playerA'] = $sa ? null : $a;
                $m['list'][$k]['playerB'] = $sb ? null : $b;
                $m['list'][$k]['status']  = 'bye';
                $m['list'][$k]['winner']  = $other;
                $m['list'][$k]['decided'] = 'bye';
                $m['list'][$k]['note']    = '重复报名的多余签位已作废，对手轮空晋级';
                if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
                $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'dedupe',
                    'text' => '多余签位作废：选手#' . $other . ' 轮空晋级（与 ' . $occ[$toU][$key] . ' 同轮次）'];
                $m['list'][$k]['updated'] = $now;
                $bye++;
                continue;
            }
            $m['list'][$k]['playerA'] = $a > 0 ? $na : null;
            $m['list'][$k]['playerB'] = $b > 0 ? $nb : null;
            $wn = (int)($x['winner'] ?? 0);
            if ($wn > 0 && isset($swap[$wn])) $m['list'][$k]['winner'] = $swap[$wn];
            if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
            $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'dedupe_swap',
                'text' => '重复报名改选保留账号：选手#' . ($sa ? $a : $b) . ' → 选手#' . $toU];
            $m['list'][$k]['updated'] = $now;
            $swapped++;
            $occ[$toU][$key] = $label;                         // 该签位已被新账号占用
        }

        /* ④ 战队全交叉赛：名册与队伍净胜都按新账号算，同步 meta.roster（替换后去重） */
        if (isset($m['meta']['roster']) && is_array($m['meta']['roster'])) {
            foreach (['A', 'B'] as $tk) {
                if (!isset($m['meta']['roster'][$tk]) || !is_array($m['meta']['roster'][$tk])) continue;
                $nr = [];
                foreach ($m['meta']['roster'][$tk] as $ru) {
                    $x1 = isset($swap[(int)$ru]) ? $swap[(int)$ru] : (int)$ru;
                    if (!in_array($x1, $nr, true)) $nr[] = $x1;
                }
                $m['meta']['roster'][$tk] = array_values($nr);
            }
        }
    }
    foreach ($m['list'] as $k => $x) {
        $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
        $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
        $aDrop = $a > 0 && in_array($a, $dropUids, true);
        $bDrop = $b > 0 && in_array($b, $dropUids, true);
        if (!$aDrop && !$bDrop) continue;

        $label = 'M' . (int)$x['id'];
        if (in_array($x['status'], ['confirmed', 'bye'], true)) {          // 已出结果：一律不动
            $manual[] = $label . '（已有结果）';
            continue;
        }
        if ($aDrop && $bDrop) {                                            // 两边都是重复账号：无法自动判定
            $manual[] = $label . '（双方都是重复账号）';
            continue;
        }

        if ($fmt === 'vsroll') {
            if (!empty($x['reportA']) || !empty($x['reportB'])) {          // 已有人上报：交给主办方
                $manual[] = $label . '（已有人上报）';
                continue;
            }
            unset($m['list'][$k]);
            $removed++;
            continue;
        }

        $keepUid = $aDrop ? $b : $a;
        $dropUid = $aDrop ? $a : $b;
        $m['list'][$k]['playerA'] = $aDrop ? null : $a;
        $m['list'][$k]['playerB'] = $bDrop ? null : $b;
        $m['list'][$k]['status']  = 'bye';
        $m['list'][$k]['winner']  = $keepUid;
        $m['list'][$k]['decided'] = 'bye';
        $m['list'][$k]['note']    = '重复报名账号（uid ' . $dropUid . '）已剔除，对手轮空晋级';
        if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
        $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'dedupe',
            'text' => '重复报名剔除：uid ' . $dropUid . ' 离场，选手#' . $keepUid . ' 轮空晋级'];
        $m['list'][$k]['updated'] = $now;
        $bye++;
    }
    if ($removed) {
        $m['list'] = array_values($m['list']);
        if (isset($m['meta']['size'])) $m['meta']['size'] = count($m['list']);
    }

    $manual = array_values(array_unique($manual));                 // 同一场次可能被两条规则同时列出

    if (!json_write($GLOBALS['playersFile'], $players)) err('写入报名数据失败，请检查赛事数据目录写权限', 500);
    if (($bye > 0 || $removed > 0 || $swapped > 0 || $rolled > 0) && !json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);

    $users = load_users();
    $umap  = users_map($users);
    $nm    = function ($u) use ($umap) { return isset($umap[$u]) ? display_name($umap[$u]) : ('选手#' . $u); };
    $who   = [];
    foreach ($info as $d) $who[] = '「' . $d['battletag'] . '」保留 ' . $nm($d['keepUid']) . '、作废 ' . $nm($d['uid']);
    $msg = '已处理 ' . count($info) . ' 条重复报名：' . implode('；', array_slice($who, 0, 4)) . (count($who) > 4 ? ' 等' : '')
        . '。重复账号已标记为「已弃赛」（' . $marked . ' 个）';
    if ($restored > 0) $msg .= '；改选生效：' . $restored . ' 个账号已恢复「正选」';
    if ($swapped > 0)  $msg .= '；' . $swapped . ' 场对阵已转记到改选后的账号名下（选手本人继续比赛，无需重生成赛程）';
    if ($rolled > 0)   $msg .= '；已撤销 ' . $rolled . ' 场原先判出的「轮空」，还给该选手本人打';
    if ($restored > 0 && $fmt === 'vsroll') $msg .= '；⚠ 战队赛被删除的场次无法自动恢复，请「重新生成对阵」或人工补录';
    if ($bye > 0 && ($swapped > 0 || $restored > 0)) {
        $msg .= '；另有 ' . $bye . ' 场属于「多余签位」（原两个账号在同一轮各有一场），已作废并判对手轮空晋级';
    } elseif ($bye > 0) {
        $msg .= '；' . $bye . ' 场未开打的比赛已判对手轮空晋级';
    }
    if ($removed > 0) $msg .= '；' . $removed . ' 场未开打的战队赛场次已删除（该队少一人，建议补人或按规则扣减）';
    if ($manual)      $msg .= '；⚠ 以下场次未自动改动，请人工处理：' . implode('、', array_slice($manual, 0, 8)) . (count($manual) > 8 ? ' 等' : '');
    ok(['message' => $msg,
        'detail'  => ['marked' => $marked, 'restored' => $restored, 'swapped' => $swapped,
                      'bye' => $bye, 'removed' => $removed, 'manual' => $manual,
                      'dropped' => array_map(function ($d) { return ['uid' => $d['uid'], 'keepUid' => $d['keepUid'], 'battletag' => $d['battletag']]; }, $info)]]);
}

/* ---------- 手动剔除某条报名（重复报名 / 改战网 ID 后重新报名）----------
 * 与「一键剔除重复报名」同一套处理，区别是**由主办方直接指定哪一条报名作废** ——
 * 用于「按战网 ID 去重」抓不到的场合：例如他改名叫 A#1111 报了名，后来改名成 B#2222
 * 又报了一次，两条报名的战网 ID 已经不一样，系统无法认定是同一个人。
 *   参数：uid = 要作废的那条报名的账号；to = 把该报名名下的场次转记给谁（0 = 不转记）。
 *   · 转记（推荐「同一个人换了新号」时用）：场次（含已出结果的）改挂到新账号名下，赛程保持完整；
 *     并撤销此前因新账号被剔除而判出的「轮空」，让本人继续把比赛打完。
 *   · 不转记：未开打的场次判对手轮空晋级（战队全交叉赛则删除），已出结果的列入人工清单。
 * 被剔除的账号在报名表里标记「已弃赛」并写明原因，记录保留可赛后查档。
 */
if ($action === 'admin_reg_out' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $uid = (int)($body['uid'] ?? 0);
    $to  = (int)($body['to'] ?? 0);
    if ($uid <= 0) err('请指定要剔除的报名账号');

    $ev      = load_event();
    $players = load_players();
    $umap    = users_map(load_users());
    $nm      = function ($u) use ($umap) { return isset($umap[(int)$u]) ? display_name($umap[(int)$u]) : ('选手#' . (int)$u); };
    $fmt     = $ev['format'] ?? 'single';
    $now     = now_str();

    $idx = reg_by_uid_index($players, $uid);
    if ($idx < 0) err('该账号在本场没有报名记录');
    if (slot_of($players['list'][$idx]) === 'out') err('这条报名已经是「已弃赛」状态，无需再处理');
    if ($to === $uid) err('转记目标不能是被剔除的账号本身');
    if ($to > 0) {
        $ti = reg_by_uid_index($players, $to);
        if ($ti < 0) err('转记目标账号在本场没有报名记录（请让他先报名，或选择「不转记」）');
        if (slot_of($players['list'][$ti]) === 'out' || ($players['list'][$ti]['status'] ?? '') === 'rejected') {
            err('转记目标账号的报名不是有效状态（已弃赛 / 已驳回）');
        }
    }

    $players['list'][$idx]['slot']      = 'out';
    $players['list'][$idx]['outAt']     = $now;
    $players['list'][$idx]['outReason'] = $to > 0
        ? '主办方处理：本账号报名作废，名下场次已转记给账号「' . $nm($to) . '」（同一个人换号参赛）'
        : '主办方处理：本场报名作废（重复报名 / 改战网 ID 后重新报名），本账号不再参赛';

    $m = load_matches();
    $bye = 0; $removed = 0; $moved = 0; $rolled = 0; $manual = [];

    if ($to > 0) {
        /* 1) 先把此前因「转记目标」被判出的轮空撤销（他之前作为重复账号被剔除过，
              现在改用这个号参赛，他原本那个签位要还给他）—— 必须在转记之前，
              这样下面的「签位占用」表才是最新的。 */
        foreach ($m['list'] as $k => $x) {
            if (($x['status'] ?? '') !== 'bye') continue;
            if (strpos((string)($x['note'] ?? ''), '（uid ' . $to . '）') === false) continue;
            if ($x['playerA'] === null && $x['playerB'] !== null) $m['list'][$k]['playerA'] = $to;
            elseif ($x['playerB'] === null && $x['playerA'] !== null) $m['list'][$k]['playerB'] = $to;
            else continue;
            $m['list'][$k]['status']  = 'pending';
            $m['list'][$k]['winner']  = null;
            $m['list'][$k]['decided'] = '';
            $m['list'][$k]['note']    = '';
            if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
            $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'reg_out_rollback',
                'text' => '转记后恢复选手#' . $to . ' 的该场对局（原判轮空已撤销）'];
            $m['list'][$k]['updated'] = $now;
            $rolled++;
        }

        /* 2) 目标账号当前已占用的「签位」（同一轮次 / 战队赛同一对手）。
              转记若撞上，说明这条是「多余签位」—— 必须作废而不是转记，
              否则他会在同一轮冒出两场比赛（这正是「转记后一个人两场」的根因）。 */
        $occ = [];
        foreach ($m['list'] as $x) {
            $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
            $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
            if ($a === $uid || $b === $uid) continue;                 // 待处理账号的场次不算占用
            if ($a !== $to && $b !== $to) continue;
            $occ[match_slot_key($x, $fmt, $to)] = 'M' . (int)$x['id'];
        }

        /* 3) 逐场处理：不撞车 → 转记给新账号；撞车 → 作废（淘汰赛判对手轮空 / 战队赛删场） */
        foreach ($m['list'] as $k => $x) {
            $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
            $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
            $hitA = ($a === $uid); $hitB = ($b === $uid);
            if (!$hitA && !$hitB) continue;
            $label = 'M' . (int)$x['id'];
            $key   = match_slot_key($x, $fmt, $uid);

            if (isset($occ[$key])) {                                  // 撞车 = 多余签位
                if (in_array($x['status'], ['confirmed', 'bye'], true)) {
                    $manual[] = $label . '（与 ' . $occ[$key] . ' 属同一轮次且已有结果，请人工留一场）';
                    continue;
                }
                if ($fmt === 'vsroll') {
                    unset($m['list'][$k]);
                    $removed++;
                    continue;
                }
                $other = $hitA ? $b : $a;                             // 晋级的是对手那一侧
                $m['list'][$k]['playerA'] = $hitA ? null : $a;
                $m['list'][$k]['playerB'] = $hitB ? null : $b;
                $m['list'][$k]['status']  = 'bye';
                $m['list'][$k]['winner']  = $other;
                $m['list'][$k]['decided'] = 'bye';
                $m['list'][$k]['note']    = '重复报名账号（uid ' . $uid . '）的多余签位已作废，对手轮空晋级';
                if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
                $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'reg_out',
                    'text' => '多余签位作废：选手#' . $other . ' 轮空晋级（另一条报名已用 ' . $occ[$key] . ' 在同一轮出赛）'];
                $m['list'][$k]['updated'] = $now;
                $bye++;
                continue;
            }

            /* 不撞车：转记（含已出结果的场次，避免战绩丢在作废账号上） */
            $na = $hitA ? $to : $a;
            $nb = $hitB ? $to : $b;
            if ($na > 0 && $na === $nb) {
                $manual[] = $label . '（转记后双方为同一账号）';
                continue;
            }
            $m['list'][$k]['playerA'] = $a > 0 ? $na : null;
            $m['list'][$k]['playerB'] = $b > 0 ? $nb : null;
            if ((int)($x['winner'] ?? 0) === $uid) $m['list'][$k]['winner'] = $to;
            if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
            $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'reg_out',
                'text' => '报名剔除并转记：选手#' . $uid . ' → 选手#' . $to];
            $m['list'][$k]['updated'] = $now;
            $moved++;
            $occ[$key] = $label;                                      // 该签位已被新账号占用
        }

        /* 4) 战队全交叉赛名册同步（替换后去重：新账号可能本来就在同一队名册里） */
        if (isset($m['meta']['roster']) && is_array($m['meta']['roster'])) {
            foreach (['A', 'B'] as $tk) {
                if (!isset($m['meta']['roster'][$tk]) || !is_array($m['meta']['roster'][$tk])) continue;
                $nr = [];
                foreach ($m['meta']['roster'][$tk] as $ru) {
                    $x1 = ((int)$ru === $uid) ? $to : (int)$ru;
                    if (!in_array($x1, $nr, true)) $nr[] = $x1;
                }
                $m['meta']['roster'][$tk] = array_values($nr);
            }
        }
    } else {
        /* 不转记：未开打的场次判对手轮空（战队赛删除），已出结果的一律不动 */
        foreach ($m['list'] as $k => $x) {
            $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
            $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
            $hitA = ($a === $uid); $hitB = ($b === $uid);
            if (!$hitA && !$hitB) continue;
            $label = 'M' . (int)$x['id'];
            if (in_array($x['status'], ['confirmed', 'bye'], true)) { $manual[] = $label . '（已有结果）'; continue; }
            if ($fmt === 'vsroll') {
                if (!empty($x['reportA']) || !empty($x['reportB'])) { $manual[] = $label . '（已有人上报）'; continue; }
                unset($m['list'][$k]);
                $removed++;
                continue;
            }
            $keepUid = $hitA ? $b : $a;
            $m['list'][$k]['playerA'] = $hitA ? null : $a;
            $m['list'][$k]['playerB'] = $hitB ? null : $b;
            $m['list'][$k]['status']  = 'bye';
            $m['list'][$k]['winner']  = $keepUid;
            $m['list'][$k]['decided'] = 'bye';
            $m['list'][$k]['note']    = '报名被主办方剔除（uid ' . $uid . '），对手轮空晋级';
            if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
            $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'reg_out',
                'text' => '主办方剔除报名：uid ' . $uid . ' 离场，选手#' . $keepUid . ' 轮空晋级'];
            $m['list'][$k]['updated'] = $now;
            $bye++;
        }
    }
    if ($removed) {
        $m['list'] = array_values($m['list']);
        if (isset($m['meta']['size'])) $m['meta']['size'] = count($m['list']);
    }
    $manual = array_values(array_unique($manual));                 // 同一场次可能被两条规则同时列出

    if (!json_write($GLOBALS['playersFile'], $players)) err('写入报名数据失败，请检查赛事数据目录写权限', 500);
    if (($bye > 0 || $removed > 0 || $moved > 0 || $rolled > 0) && !json_write($GLOBALS['matchesFile'], $m)) {
        err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
    }

    $msg = '已把「' . $nm($uid) . '」的报名标记为「已弃赛」';
    if ($rolled > 0)  $msg .= '；已撤销 ' . $rolled . ' 场原先判出的「轮空」，还给「' . $nm($to) . '」本人打';
    if ($moved > 0)   $msg .= '；' . $moved . ' 场对阵已转记到「' . $nm($to) . '」名下（他继续参赛，赛程不用重新生成）';
    if ($bye > 0 && $to > 0) {
        $msg .= '；另有 ' . $bye . ' 场属于「多余签位」（他另一条报名已在同一轮出赛），已作废并判对手轮空晋级';
    } elseif ($bye > 0) {
        $msg .= '；' . $bye . ' 场未开打的比赛已判对手轮空晋级';
    }
    if ($removed > 0) $msg .= '；' . $removed . ' 场未开打的战队赛场次已删除（该队少一人，建议补人）';
    if ($manual)      $msg .= '；⚠ 以下场次未自动改动，请人工处理：' . implode('、', array_slice($manual, 0, 8)) . (count($manual) > 8 ? ' 等' : '');
    ok(['message' => $msg,
        'detail'  => ['uid' => $uid, 'to' => $to, 'moved' => $moved, 'rolled' => $rolled,
                      'bye' => $bye, 'removed' => $removed, 'manual' => $manual]]);
}

/* ---------- 选手介绍卡：选手自助提交（照片 + 炉石年龄 + 最好比赛成绩 + 比赛宣言）----------
 * 提交后进入「待审核」，主办方在「报名管理」里通过 / 驳回；通过后才在赛事页「选手介绍」展示。
 * 照片存到本场 uploads/（文件名 card<uid>_…），通过公开的 card_media 读取。
 * 修改后需要重新审核（防止通过后换成不当内容）。
 */
if ($action === 'card_save' && $method === 'POST') {
    $uid  = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    /* 选手卡是按赛事开关的：本场没打开就直接拒绝（前端也不会显示入口，这里防直接调接口） */
    if (empty(load_event()['cardEnabled'])) err('本场未启用「选手卡」，如需提交请联系主办方');

    $players = load_players();
    $idx = reg_by_uid_index($players, $uid);
    if ($idx < 0) err('你还没有报名本场赛事，请先报名');
    $r = $players['list'][$idx];
    if (($r['status'] ?? '') === 'rejected') err('你的报名已被驳回，无法提交选手卡，请联系主办方');
    if (slot_of($r) === 'out') err('你的报名已作废（弃赛），无法提交选手卡');

    $c = card_of($r);
    $c['age']   = clean_str($body['age'] ?? '', 12);
    $c['best']  = clean_str($body['best'] ?? '', 60);
    $c['motto'] = clean_str($body['motto'] ?? '', 60);

    if (!empty($body['photoData'])) {
        /* 赛事内直接上传（覆盖全局照片，兼容旧前端 / 特殊需求） */
        $fn = save_data_img($body['photoData'], $GLOBALS['upDir'], 'card' . (int)$uid . '_');
        if ($fn === null) err('照片无效或超过 2.5MB，请换一张（建议 800×800 以内）');
        if ($c['photo'] !== '' && is_file($GLOBALS['upDir'] . '/' . $c['photo'])) @unlink($GLOBALS['upDir'] . '/' . $c['photo']);
        $c['photo'] = $fn;
    } else {
        /* 默认：从个人中心「全局选手资料」照片同步过来——照片统一在个人中心管理，赛事卡不再单独传图。
           把站点级 profile_photos/ 的图复制到本场 uploads/（快照），保证赛事页门禁 / 审核 / 导出等既有逻辑无需改动。
           全局照片为空时不处理，保留本卡已有照片（避免只改宣言时误删旧图）。 */
        $gpp = user_pp(load_users(), $uid);
        $gsrc = $gpp['photo'] !== '' ? ($GLOBALS['ppDir'] . '/' . basename($gpp['photo'])) : '';
        if ($gsrc !== '' && is_file($gsrc)) {
            $ext = strtolower(pathinfo($gpp['photo'], PATHINFO_EXTENSION));
            $fn  = 'card' . (int)$uid . '_' . date('YmdHis') . '_' . substr(bin2hex(random_bytes(3)), 0, 6) . '.' . $ext;
            if (@copy($gsrc, $GLOBALS['upDir'] . '/' . $fn)) {
                if ($c['photo'] !== '' && is_file($GLOBALS['upDir'] . '/' . $c['photo'])) @unlink($GLOBALS['upDir'] . '/' . $c['photo']);
                $c['photo'] = $fn;
            }
        }
    }

    if (!card_has_content($c)) err('请至少填写一项：照片 / 炉石年龄 / 最好比赛成绩 / 比赛宣言');
    $c['status'] = 'pending';
    $c['reason'] = '';
    $c['at']     = now_str();
    $c['atBy']   = '';
    $players['list'][$idx]['card'] = $c;
    if (!json_write($GLOBALS['playersFile'], $players)) err('写入报名数据失败，请检查赛事数据目录写权限', 500);
    ok(['message' => '选手卡已提交，主办方审核通过后展示在赛事页「选手介绍」', 'card' => $c]);
}

/* ---------- 选手介绍卡：主办方导出（CSV，方便做名单 / 宣传图 / 备份）---------- */
if ($action === 'card_export' && $method === 'GET') {
    need_admin();
    $players = load_players();
    $umap = users_map(load_users());
    $ev   = load_event();
    $st   = ['pending' => '待审核', 'approved' => '已通过', 'rejected' => '已驳回', '' => '未提交'];
    $rows = [];
    foreach ($players['list'] as $r) {
        $c = card_of($r);
        if (!card_has_content($c)) continue;                 // 没填过的不导出
        $u = isset($umap[(int)$r['uid']]) ? $umap[(int)$r['uid']] : null;
        $rows[] = [
            'uid'      => (int)$r['uid'],
            '昵称'      => $u ? display_name($u) : ('选手#' . (int)$r['uid']),
            '用户名'    => $u ? (string)($u['u'] ?? '') : '',
            '战网ID'    => (string)($r['battletag'] ?? ''),
            '战队'      => strtoupper(trim((string)($r['team'] ?? ''))),
            '报名状态'  => (string)($r['status'] ?? ''),
            '炉石年龄'  => (string)$c['age'],
            '最好成绩'  => (string)$c['best'],
            '比赛宣言'  => (string)$c['motto'],
            '审核状态'  => isset($st[(string)$c['status']]) ? $st[(string)$c['status']] : (string)$c['status'],
            '驳回原因'  => (string)$c['reason'],
            '提交时间'  => (string)$c['at'],
            '审核时间'  => (string)$c['atBy'],
            '照片文件'  => (string)$c['photo'],
            '照片链接'  => $c['photo'] !== ''
                ? (req_event_slug() . '/uploads/' . $c['photo'])
                : '',
        ];
    }
    $head = ['uid', '昵称', '用户名', '战网ID', '战队', '报名状态', '炉石年龄', '最好成绩', '比赛宣言',
             '审核状态', '驳回原因', '提交时间', '审核时间', '照片文件', '照片链接'];
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="cards-' . req_event_slug() . '.csv"');
    echo "\xEF\xBB\xBF";                                     // Excel 打开中文不乱码
    $out = fopen('php://output', 'w');
    /* 显式给出分隔符 / 引号 / 转义符：PHP 8.4 起 $escape 不给会报 Deprecated 并混进 CSV 里 */
    fputcsv($out, $head, ',', '"', '\\');
    foreach ($rows as $r) fputcsv($out, array_map(function ($k) use ($r) { return $r[$k]; }, $head), ',', '"', '\\');
    fclose($out);
    exit;
}

/* ---------- 选手介绍卡审核（主办方）：approve / reject / del / approve_all ---------- */
if ($action === 'card_decide' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $act    = (string)($body['act'] ?? '');
    $uid    = (int)($body['uid'] ?? 0);
    $reason = clean_str($body['reason'] ?? '', 100);
    $players = load_players();
    $now = now_str();

    /* 一键批量通过（16 人战队赛最省事） */
    if ($act === 'approve_all') {
        $n = 0;
        foreach ($players['list'] as $i => $r) {
            $c = card_of($r);
            if ($c['status'] !== 'pending' || !card_has_content($c)) continue;
            $c['status'] = 'approved'; $c['reason'] = ''; $c['atBy'] = $now;
            $players['list'][$i]['card'] = $c;
            $n++;
        }
        if ($n === 0) err('当前没有待审核的选手卡');
        if (!json_write($GLOBALS['playersFile'], $players)) err('写入报名数据失败，请检查赛事数据目录写权限', 500);
        audit_log('card_approve_all', 0, '批量通过选手卡 ' . $n . ' 张');
        ok(['message' => '已批量通过 ' . $n . ' 张选手卡，赛事页「选手介绍」立即可见', 'count' => $n]);
    } else {
        /* 注意：ok() 不会终止脚本，分支必须互斥，否则会继续往下执行并覆盖结果 */
        $idx = reg_by_uid_index($players, $uid);
        if ($idx < 0) err('该账号在本场没有报名记录');
        $c = card_of($players['list'][$idx]);

        if ($act === 'del') {
            if ($c['photo'] !== '' && is_file($GLOBALS['upDir'] . '/' . $c['photo'])) @unlink($GLOBALS['upDir'] . '/' . $c['photo']);
            unset($players['list'][$idx]['card']);
            if (!json_write($GLOBALS['playersFile'], $players)) err('写入报名数据失败，请检查赛事数据目录写权限', 500);
            audit_log('card_del', $uid, '删除选手卡');
            ok(['message' => '已删除该选手卡（选手可重新提交）']);
        } else {
            if (!card_has_content($c)) err('该选手还没有提交选手卡');
            if ($act === 'approve') {
                $c['status'] = 'approved'; $c['reason'] = ''; $c['atBy'] = $now;
            } elseif ($act === 'reject') {
                if ($reason === '') err('请填写驳回原因（选手会看到）');
                $c['status'] = 'rejected'; $c['reason'] = $reason; $c['atBy'] = $now;
            } else {
                err('未知操作');
            }
            $players['list'][$idx]['card'] = $c;
            if (!json_write($GLOBALS['playersFile'], $players)) err('写入报名数据失败，请检查赛事数据目录写权限', 500);
            audit_log('card_' . $act, $uid, $act === 'approve' ? '通过选手卡' : ('驳回选手卡：' . $reason));
            ok(['message' => $act === 'approve' ? '已通过，赛事页「选手介绍」立即可见' : '已驳回，选手可修改后重新提交', 'card' => $c]);
        }
    }
}

/* ---------- 保存本场赞助设置 ---------- */
if ($action === 'admin_sponsor_save' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $cfg = load_sponsor();
    $cfg['open'] = !empty($body['open']);
    $cfg['wallOpen'] = !empty($body['wallOpen']);
    $cfg['showNote'] = !empty($body['showNote']);
    $cfg['notice'] = clean_str($body['notice'] ?? '', 500);
    if (array_key_exists('min', $body)) {
        $min = (float)$body['min'];
        if ($min < 0.01) $min = 1;
        if ($min > 100000) $min = 100000;
        $cfg['min'] = round($min, 2);
    }
    // 只保留有效的站点收款人
    $sponsors = load_sponsors();
    $ids = array_filter(array_map('intval', is_array($body['recipients'] ?? null) ? $body['recipients'] : []));
    $valid = [];
    foreach ($ids as $rid) {
        if (sponsor_recipient_by_id($sponsors, $rid)) $valid[] = $rid;
    }
    $cfg['recipients'] = array_values(array_unique($valid));
    if ($cfg['open'] && empty($cfg['recipients'])) err('开启赞助前请至少选择一个收款人（或先到“收款人管理”添加）');
    if (!save_sponsor($cfg)) err('保存失败，请检查赛事数据目录写权限', 500);
    ok(['message' => '赞助设置已保存']);
}

/* ---------- 新增 / 编辑站点级收款人（可上传微信/支付宝收款码） ---------- */
if ($action === 'admin_recipient_save' && $method === 'POST') {
    need_admin();
    global $sponsorQrDir;
    $body = json_decode(file_get_contents('php://input'), true);
    $name = clean_str($body['name'] ?? '', 40);
    $note = clean_str($body['note'] ?? '', 200);
    if ($name === '') err('请填写收款人名称（例如：长歌杯组委会-张三）');
    $id = (int)($body['id'] ?? 0);
    $sponsors = load_sponsors();

    $rcpt = null;
    if ($id > 0) {
        $idx = -1;
        foreach ($sponsors['list'] as $i => $r) { if ((int)$r['id'] === $id) { $rcpt = $r; $idx = $i; break; } }
        if (!$rcpt) err('收款人不存在');
    } else {
        $sponsors['seq']++;
        $id = (int)$sponsors['seq'];
        $idx = count($sponsors['list']);
        $rcpt = ['id' => $id, 'name' => '', 'note' => '', 'wxQr' => '', 'aliQr' => ''];
        $sponsors['list'][] = &$rcpt;
    }

    $rcpt['name'] = $name;
    $rcpt['note'] = $note;

    // 上传/替换/清除微信收款码
    if (!empty($body['wxQrData'])) {
        $img = decode_shot($body['wxQrData']);
        if ($img === null) err('微信收款码图片无效或超过 2.5MB，请重试');
        $fn = 'r' . $id . '_wx_' . date('YmdHis') . '.' . $img['ext'];
        if (!@file_put_contents($sponsorQrDir . '/' . $fn, $img['bin'])) err('保存收款码失败，请检查 data/sponsor_qr 写权限', 500);
        if (!empty($rcpt['wxQr']) && is_file($sponsorQrDir . '/' . $rcpt['wxQr'])) @unlink($sponsorQrDir . '/' . $rcpt['wxQr']);
        $rcpt['wxQr'] = $fn;
    } elseif (!empty($body['clearWx'])) {
        if (!empty($rcpt['wxQr']) && is_file($sponsorQrDir . '/' . $rcpt['wxQr'])) @unlink($sponsorQrDir . '/' . $rcpt['wxQr']);
        $rcpt['wxQr'] = '';
    }
    // 支付宝收款码
    if (!empty($body['aliQrData'])) {
        $img = decode_shot($body['aliQrData']);
        if ($img === null) err('支付宝收款码图片无效或超过 2.5MB，请重试');
        $fn = 'r' . $id . '_ali_' . date('YmdHis') . '.' . $img['ext'];
        if (!@file_put_contents($sponsorQrDir . '/' . $fn, $img['bin'])) err('保存收款码失败，请检查 data/sponsor_qr 写权限', 500);
        if (!empty($rcpt['aliQr']) && is_file($sponsorQrDir . '/' . $rcpt['aliQr'])) @unlink($sponsorQrDir . '/' . $rcpt['aliQr']);
        $rcpt['aliQr'] = $fn;
    } elseif (!empty($body['clearAli'])) {
        if (!empty($rcpt['aliQr']) && is_file($sponsorQrDir . '/' . $rcpt['aliQr'])) @unlink($sponsorQrDir . '/' . $rcpt['aliQr']);
        $rcpt['aliQr'] = '';
    }
    if (!save_sponsors($sponsors)) err('保存失败，请检查 data/ 写权限', 500);
    ok(['message' => $idx >= 0 && $id > 0 ? '收款人已更新' : '收款人已添加', 'id' => $id]);
}

/* ---------- 删除站点级收款人 ---------- */
if ($action === 'admin_recipient_del' && $method === 'POST') {
    need_admin();
    global $sponsorQrDir;
    $body = json_decode(file_get_contents('php://input'), true);
    $id = (int)($body['id'] ?? 0);
    $sponsors = load_sponsors();
    foreach ($sponsors['list'] as $i => $r) {
        if ((int)$r['id'] === $id) {
            foreach (['wxQr', 'aliQr'] as $k) {
                if (!empty($r[$k]) && is_file($sponsorQrDir . '/' . $r[$k])) @unlink($sponsorQrDir . '/' . $r[$k]);
            }
            array_splice($sponsors['list'], $i, 1);
            break;
        }
    }
    // 若本场启用了该收款人，从启用列表中移除
    $cfg = load_sponsor();
    $cfg['recipients'] = array_values(array_filter(array_map('intval', $cfg['recipients']), function ($rid) use ($id) { return $rid !== $id; }));
    if (!save_sponsors($sponsors) || !save_sponsor($cfg)) err('保存失败，请检查目录写权限', 500);
    ok(['message' => '收款人已删除']);
}

/* ---------- 赞助流水处理：确认到账 / 删除 ---------- */
if ($action === 'admin_sponsor_decide' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $flowId = (int)($body['flow_id'] ?? 0);
    $act = (string)($body['act'] ?? '');
    if (!in_array($act, ['confirm', 'del'], true)) err('非法操作');
    $cfg = load_sponsor();
    $idx = sponsor_flow_by_id($cfg, $flowId);
    if ($idx < 0) err('找不到该条赞助记录');
    if ($act === 'confirm') {
        if ($cfg['list'][$idx]['status'] === 'confirmed') err('该记录已确认到账');
        $cfg['list'][$idx]['status'] = 'confirmed';
        $cfg['list'][$idx]['confirmedAt'] = now_str();
    } else {
        if (!empty($cfg['list'][$idx]['shot'])) {
            $f = $GLOBALS['upDir'] . '/' . $cfg['list'][$idx]['shot'];
            if (is_file($f)) @unlink($f);
        }
        array_splice($cfg['list'], $idx, 1);
    }
    if (!save_sponsor($cfg)) err('保存失败，请检查目录写权限', 500);
    ok(['message' => $act === 'confirm' ? '已确认到账，该记录已展示到赞助墙' : '已删除该条赞助记录']);
}

/* ---------- 生成第 1 轮对阵（开始比赛） ---------- */
if ($action === 'bracket_gen' && $method === 'POST') {
    need_admin();
    $ev = load_event();
    $m = load_matches();
    /* 双战队阵营战：对阵由阵营战引擎（api/team.php）在自己的数据文件里生成，
       在这里按普通赛制布阵只会得到一份没用的签表，还会和阵营战数据打架 → 直接拦下并引导到对应入口。 */
    if (is_team_battle($ev)) {
        $names = array_column(vs_teams_view($ev), 'name');
        err('本赛事是【双战队阵营战' . ($names ? '（' . implode(' VS ', $names) . '）' : '') . '】，'
            . '对阵不能按普通赛制抽签生成。请打开「战队对阵」页 →「主办方操作台」→「建队并生成首轮阵营战」开赛：'
            . team_battle_url(req_event_slug()));
    }
    // 已有对局且出现过任何上报/判定 → 不允许直接重排
    if (!empty($m['list'])) {
        $dirty = false;
        foreach ($m['list'] as $x) {
            if ($x['reportA'] || $x['reportB'] || in_array($x['status'], ['disputed', 'confirmed'], true)) { $dirty = true; break; }
        }
        if ($dirty) err('已有比赛产生成绩，无法重新抽签；如需重置请使用“重置赛事”');
    }
    $players = load_players();
    /* 抽签前按战网 ID 筛查重复报名（同一人两个号都报名 → 会被抽成两个签位），并把被忽略的账号提示给主办方 */
    $dupInfo = [];
    regs_dedupe_by_bt($players, $dupInfo);
    $dupNote = '';
    if ($dupInfo) {
        $parts = [];
        foreach ($dupInfo as $d) {
            $parts[] = $d['battletag'] . '（忽略 uid ' . $d['uid'] . '，保留 uid ' . $d['keepUid'] . '）';
        }
        $dupNote = '　|　⚠ 发现同一战网 ID 有 ' . count($dupInfo) . ' 条重复报名，已<b>只按一条抽签</b>：'
            . implode('、', array_slice($parts, 0, 4)) . (count($parts) > 4 ? ' 等' : '')
            . '。建议到「报名管理」把多余的账号驳回，避免同一人出现在多处对阵里。';
    }
    if (($ev['format'] ?? 'single') === 'mixed') {
        /* 分段赛制：前段就是单败 → 复用单败生成；再把「分段配置」写进 meta，打到门槛自动转双败 */
        $res = bracket_generate($ev, $players);
        $mmx = load_matches();
        $mmx['meta']['staged'] = mixed_cfg($ev);
        $mmx['meta']['format'] = 'single';
        json_write($GLOBALS['matchesFile'], $mmx);
        $c = mixed_cfg($ev);
        ok(['message' => '已按当前 ' . $res['players'] . ' 名选手生成【分段赛制】第 1 轮对阵：'
            . '前段单败（' . (int)$c['pre']['cc'] . ' 职业 · 单场 BO' . (int)$c['pre']['bo'] . '），'
            . '打到只剩 ' . (int)$c['size'] . ' 人后系统自动转入双败（' . (int)$c['post']['cc'] . ' 职业 · 单场 BO' . (int)$c['post']['bo'] . '），同一赛事内完成，无需新建赛事。'
            . clan_note($res) . $dupNote, 'rounds' => $res['rounds']]);
    }
    if (($ev['format'] ?? 'single') === 'vsroll') {
        $res = bracket_generate_vsroll($ev, $players);
        ok(['message' => '已按当前两队名单生成【战队全交叉净胜赛】对阵：'
            . '每队 ' . (int)$ev['vsRoll']['teamSize'] . ' 人，共 ' . $res['cross'] . ' = ' . $res['size'] . ' 场（每场 BO' . (int)$ev['bestOf'] . ' 征服）。'
            . '两队选手两两交战、全部打完后按「全员净胜」判定胜负，无需逐轮推进。'
            . $dupNote,
            'rounds' => 1]);
    }
    if (($ev['format'] ?? 'single') === 'double') {
        $res = bracket_generate_double($ev, $players);
        ok(['message' => '已按当前 ' . $res['players'] . ' 名选手生成【双败淘汰】对阵（胜者组 + 败者组，共 ' . $res['rounds'] . ' 个阶段）。'
            . '当前开放“胜者组第 1 轮”，每阶段全部出结果后系统将自动开启下一阶段；赛程图空位将显示 TBD。'
            . clan_note($res) . $dupNote, 'rounds' => $res['rounds']]);
    }
    if (($ev['format'] ?? 'single') === 'grouped') {
        $res = bracket_generate_grouped($ev, $players);
        ok(['message' => '已按当前 ' . $res['players'] . ' 名选手生成【分组双败】对阵：'
            . '分组 ' . $res['groups'] . '，共 ' . $res['rounds'] . ' 个阶段。'
            . ($res['hasFinal'] ? '各小组首轮对阵已同时开启（四组并行进行），组内赛制：胜者组BO3 / 败者组BO1 / 败者组决赛BO3 / 小组决赛BO5；各组出线后自动进入决赛日（双败BO5、总决赛BO7），每阶段自动开启下一阶段。'
                              : '单组小组双败（胜者组BO3 / 败者组BO1 / 败者组决赛BO3 / 小组决赛BO5），出线者即冠军。')
            . '赛程图空位将显示 TBD。'
            . clan_note($res) . $dupNote, 'rounds' => $res['rounds']]);
    }
    if (($ev['format'] ?? 'single') === 'roundtable') {
        $res = bracket_generate_roundtable($ev, $players);
        $cfg = rt_cfg($ev);
        $finTxt = $res['hasFinal']
            ? '；各桌出线后自动进入' . rt_fin_name((int)($res['finSize'] ?? 0))
              . '赛段（' . rt_rule_text($cfg['final']) . ' 单败）'
            : '';
        $preTxt = ((int)($res['prelimRounds'] ?? 0) > 0)
            ? '① 预选赛段：' . $res['players'] . ' 人按 ' . $res['preSize'] . ' 签位单败，'
              . '打 ' . $res['prelimRounds'] . ' 轮决出 ' . $res['toSize'] . ' 强（'
              . rt_rule_text($cfg['prelim']['rule']) . '），已开启首轮。'
            : '';
        $tblTxt = ((int)($res['prelimRounds'] ?? 0) > 0)
            ? '② 圆桌段：' . $res['toSize'] . ' 强随机分 ' . count(explode(' / ', $res['tables']))
              . ' 桌（' . $res['tables'] . '）各桌同步打桌内双败，桌内统一 '
              . rt_rule_text($cfg['table']) . '，每桌决出 ' . rt_qualify_text($ev) . ' 出线者'
            : ('分桌 ' . $res['tables'] . ' 各桌同步打桌内双败（' . rt_rule_text($cfg['table'])
               . '），每桌决出 ' . rt_qualify_text($ev) . ' 出线者');
        $pubTxt = !empty($res['draftReady'])
            ? '　|　分桌<b>排阵草稿已生成</b>：请在「对阵与战绩」上方预览，可直接点选手交换所在桌；'
              . '确认无误后点<b>「确认发布」</b>各桌才正式开赛（<b>发布前选手端看不到分桌</b>）。'
            : '　|　预选赛段打完后系统会自动生成分桌<b>排阵草稿</b>，届时请在「对阵与战绩」上方预览确认后再<b>发布</b>；发布前选手端看不到分桌。';
        ok(['message' => '已按当前 ' . $res['players'] . ' 名选手生成【圆桌赛制】对阵，共 '
            . $res['rounds'] . ' 个阶段：' . $preTxt . $tblTxt . $finTxt
            . '。每阶段全部出结果后系统自动开启下一阶段，赛程图空位将显示 TBD。'
            . $pubTxt . clan_note($res) . $dupNote, 'rounds' => $res['rounds']]);
    }
    $res = bracket_generate($ev, $players);
    ok(['message' => '已按当前 ' . $res['players'] . ' 名选手生成对阵（共 ' . $res['size'] . ' 签位，' . $res['rounds'] . ' 轮），轮空选手已自动晋级。'
        . clan_note($res) . $dupNote, 'rounds' => $res['rounds']]);
}

/* ---------- 单场作废：判另一方轮空晋级 ----------
 * 用途：同一人两个号都进了签表（重复报名 / 改了战网 ID 后重报）时，把「多余签位」那一场作废掉，
 *       对手直接晋级。作废**不写入比分**，所以不会把 2-0 计进小局净胜与战绩 ——
 *       比让选手自报 0-2 干净（要写比分用 judge，要撤销已有成绩用 reopen）。
 *   参数：match_id；keep = 晋级一方的 uid（另一方被作废）。
 *   战队全交叉赛按净胜计分，没有「轮空晋级」概念 → 直接删除该场（不计入任何人净胜）。
 */
if ($action === 'admin_match_void' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $mid  = (int)($body['match_id'] ?? 0);
    $keep = (int)($body['keep'] ?? 0);
    if ($mid <= 0) err('请指定要作废的场次');

    $ev  = load_event();
    $fmt = $ev['format'] ?? 'single';
    $m   = load_matches();
    $idx = match_find($m, $mid);
    if ($idx === -1) err('找不到该场比赛');
    $x = $m['list'][$idx];
    $a = $x['playerA'] !== null ? (int)$x['playerA'] : 0;
    $b = $x['playerB'] !== null ? (int)$x['playerB'] : 0;
    if ($a <= 0 || $b <= 0) err('本场缺少一方选手，无需作废');
    if (($x['status'] ?? '') === 'bye') err('本场已经是「轮空晋级」状态');
    if (($x['status'] ?? '') === 'confirmed') err('本场已有成绩：请先点「标记异议」撤销成绩，再作废');
    if ($keep !== $a && $keep !== $b) err('请选择晋级的一方（必须是本场选手）');

    $drop = ($keep === $a) ? $b : $a;
    $now  = now_str();
    $umap = users_map(load_users());
    $nm   = function ($u) use ($umap) { return isset($umap[(int)$u]) ? display_name($umap[(int)$u]) : ('选手#' . (int)$u); };

    if ($fmt === 'vsroll') {
        unset($m['list'][$idx]);
        $m['list'] = array_values($m['list']);
        if (isset($m['meta']['size'])) $m['meta']['size'] = count($m['list']);
        if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
        ok(['message' => '已删除该场（战队全交叉赛按净胜计分，作废即删除，不计入任何一方的净胜）']);
    } else {
        $m['list'][$idx]['playerA'] = ($a === $drop) ? null : $a;
        $m['list'][$idx]['playerB'] = ($b === $drop) ? null : $b;
        $m['list'][$idx]['status']  = 'bye';
        $m['list'][$idx]['winner']  = $keep;
        $m['list'][$idx]['decided'] = 'bye';
        $m['list'][$idx]['note']    = '主办方作废本场（多余签位 / 弃权），' . $nm($keep) . ' 轮空晋级';
        if (!is_array($m['list'][$idx]['admin'])) $m['list'][$idx]['admin'] = [];
        $m['list'][$idx]['admin'][] = ['time' => $now, 'act' => 'void',
            'text' => '单场作废：' . $nm($drop) . '（uid ' . $drop . '）一侧作废，' . $nm($keep) . ' 轮空晋级'];
        $m['list'][$idx]['updated'] = $now;
        if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
        ok(['message' => '已作废本场：' . $nm($drop) . ' 一侧不再参赛，' . $nm($keep) .
            ' 轮空晋级（本场不写比分、不计入小局净胜与战绩）']);
    }
}

/* ---------- 换人：把某场的一侧换成另一个账号（签位改派）----------
 * 用途：抽签后要换人；或把「多余签位」（重复报名 / 弃赛留下的空签位）改派给别的选手。
 * 规则（保证「同一个人在同一轮只有一场」）：
 *   · 淘汰赛：目标账号若在同一轮（同池）另有签位，那个旧签位自动作废 → 判对手轮空晋级；
 *   · 战队全交叉赛：若与同一对手已有一场，删除重复的那场；
 *   · 旧签位已有成绩（confirmed）时不自动改，列入提示由人工处理。
 *   · 被换进来的账号会继承该场的状态：轮空签位换人后仍然轮空晋级。
 *   body = { match_id, side: 'A'|'B', uid }
 */
if ($action === 'admin_match_player' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $mid  = (int)($body['match_id'] ?? 0);
    $side = strtoupper((string)($body['side'] ?? ''));
    $uid  = (int)($body['uid'] ?? 0);
    if ($mid <= 0 || ($side !== 'A' && $side !== 'B') || $uid <= 0) err('参数不完整：请指定场次、换哪一方、换成谁');

    $ev      = load_event();
    $fmt     = $ev['format'] ?? 'single';
    $players = load_players();
    $umap    = users_map(load_users());
    $nm      = function ($u) use ($umap) { return isset($umap[(int)$u]) ? display_name($umap[(int)$u]) : ('选手#' . (int)$u); };

    $pi = reg_by_uid_index($players, $uid);
    if ($pi < 0) err('该账号在本场没有报名记录');
    if (slot_of($players['list'][$pi]) === 'out') err('该账号的报名已作废（弃赛），不能用来换人');
    if (($players['list'][$pi]['status'] ?? '') === 'rejected') err('该账号的报名已被驳回，不能用来换人');

    $m   = load_matches();
    $idx = match_find($m, $mid);
    if ($idx === -1) err('找不到该场比赛');
    $x = $m['list'][$idx];
    if (($x['status'] ?? '') === 'confirmed') err('本场已有成绩：请先「标记异议」撤销成绩，再换人');
    $oldUid = $side === 'A' ? ($x['playerA'] !== null ? (int)$x['playerA'] : 0) : ($x['playerB'] !== null ? (int)$x['playerB'] : 0);
    if ($oldUid === $uid) err('这一方已经是他了');
    $other = $side === 'A' ? ($x['playerB'] !== null ? (int)$x['playerB'] : 0) : ($x['playerA'] !== null ? (int)$x['playerA'] : 0);
    if ($other === $uid) err('换过去会变成自己打自己（对手就是这位账号）');

    $now = now_str();
    $voided = [];

    /* 1) 目标账号在同一轮（战队赛：同一对手）另有签位 → 作废那场，避免一人两场 */
    foreach ($m['list'] as $k => $y) {
        if ((int)$y['id'] === (int)$x['id']) continue;
        $ya = $y['playerA'] !== null ? (int)$y['playerA'] : 0;
        $yb = $y['playerB'] !== null ? (int)$y['playerB'] : 0;
        $hitA = ($ya === $uid); $hitB = ($yb === $uid);
        if (!$hitA && !$hitB) continue;
        if ($fmt === 'vsroll') {
            $opp = $hitA ? $yb : $ya;                              // 战队赛：只有「同对手重复」才算冲突
            if ($opp !== $other) continue;
        } else {
            if ((int)$y['round'] !== (int)$x['round']) continue;
            if ((string)($y['pool'] ?? '') !== (string)($x['pool'] ?? '')) continue;   // 双败：不同池不算冲突
        }
        $label = 'M' . (int)$y['id'];
        if (($y['status'] ?? '') === 'confirmed') {                 // 已有成绩：不自动改，交人工
            $voided[] = $label . '（已有成绩，未自动作废，请人工处理）';
            continue;
        }
        if ($fmt === 'vsroll') {
            unset($m['list'][$k]);
            $voided[] = $label . '（已删除，避免同一对手打两场）';
            continue;
        }
        $keep = $hitA ? $yb : $ya;
        if ($keep <= 0) {
            /* 该签位只剩目标账号一人（对手是空签位 / 对手已被「重复报名」剔除）：
               不能把整场删掉 —— 淘汰赛下一轮按 pos 两两配对，删场会在 pos 上留空洞，
               下一轮必然生成「只有一人」的空场；而被换下场的旧选手也会凭空消失。
               这里把「被换下场的那一方」改派进这个空签位（空签位仍是轮空晋级）。 */
            if ($oldUid > 0 && (int)$oldUid !== (int)$uid) {
                if (!empty($y['reportA'])) delete_report_shots($y['reportA']);
                if (!empty($y['reportB'])) delete_report_shots($y['reportB']);
                $m['list'][$k]['playerA'] = $hitA ? $oldUid : ($ya > 0 ? $ya : null);
                $m['list'][$k]['playerB'] = $hitB ? $oldUid : ($yb > 0 ? $yb : null);
                $m['list'][$k]['status']  = 'bye';
                $m['list'][$k]['winner']  = $oldUid;
                $m['list'][$k]['decided'] = 'bye';
                $m['list'][$k]['scoreA']  = null;
                $m['list'][$k]['scoreB']  = null;
                $m['list'][$k]['reportA'] = null;
                $m['list'][$k]['reportB'] = null;
                $m['list'][$k]['note']    = '空签位改派：' . $nm($oldUid) . ' 轮空晋级';
                if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
                $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'swap_player',
                    'text' => '空签位改派：选手#' . $oldUid . '（原 M' . (int)$x['id'] . ' ' . $side . ' 方）改派到 M' . (int)$y['id'] . '，轮空晋级'];
                $m['list'][$k]['updated'] = $now;
                $voided[] = $label . '（空签位已改派给 ' . $nm($oldUid) . '，判其轮空晋级）';
                continue;
            }
            /* 没有可改派的选手（本场另一侧本来就是空的）：保留该签位行，只清空选手，
               不删场 —— 删掉会让 pos 出现空洞，下一轮同样配出「只有一人」的空场。
               主办方可以用「🔁 换人」把这个空签位补上。 */
            if (!empty($y['reportA'])) delete_report_shots($y['reportA']);
            if (!empty($y['reportB'])) delete_report_shots($y['reportB']);
            $m['list'][$k]['playerA'] = null;
            $m['list'][$k]['playerB'] = null;
            $m['list'][$k]['status']  = 'bye';
            $m['list'][$k]['winner']  = null;
            $m['list'][$k]['decided'] = 'bye';
            $m['list'][$k]['scoreA']  = null;
            $m['list'][$k]['scoreB']  = null;
            $m['list'][$k]['reportA'] = null;
            $m['list'][$k]['reportB'] = null;
            $m['list'][$k]['note']    = '空签位（原选手已改派到 M' . (int)$x['id'] . '），可重新改派选手';
            if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
            $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'swap_player',
                'text' => '换人：选手#' . $uid . ' 改派到 M' . (int)$x['id'] . '，本场成为空签位'];
            $m['list'][$k]['updated'] = $now;
            $voided[] = $label . '（空签位，已清空选手）';
            continue;
        }
        if (!empty($y['reportA'])) delete_report_shots($y['reportA']);
        if (!empty($y['reportB'])) delete_report_shots($y['reportB']);
        $m['list'][$k]['playerA'] = $hitA ? null : $ya;
        $m['list'][$k]['playerB'] = $hitB ? null : $yb;
        $m['list'][$k]['status']  = 'bye';
        $m['list'][$k]['winner']  = $keep;
        $m['list'][$k]['decided'] = 'bye';
        $m['list'][$k]['scoreA']  = null;
        $m['list'][$k]['scoreB']  = null;
        $m['list'][$k]['reportA'] = null;
        $m['list'][$k]['reportB'] = null;
        $m['list'][$k]['note']    = '该选手已换到其它签位，本场对手轮空晋级';
        if (!is_array($m['list'][$k]['admin'])) $m['list'][$k]['admin'] = [];
        $m['list'][$k]['admin'][] = ['time' => $now, 'act' => 'swap_player',
            'text' => '换人：选手#' . $uid . ' 改派到 M' . (int)$x['id'] . '，本场作废，选手#' . $keep . ' 轮空晋级'];
        $m['list'][$k]['updated'] = $now;
        $voided[] = $label . '（判 ' . $nm($keep) . ' 轮空晋级）';
    }
    /* meta.size 的含义随赛制不同：战队全交叉赛 = 场次数；单败/双败/分组 = 签表槽位数（2^rounds）。
       旧代码无条件改写，单败赛事一旦删过场次就会把 256 写成 127，前端对阵图与轮次都会错位。 */
    if ($fmt === 'vsroll' && isset($m['meta']['size'])) $m['meta']['size'] = count($m['list']);

    /* 2) 换人：轮空签位换人后仍是轮空晋级；
          但若原本的空签位这次被补上了对手（双方都到齐），要变回正常对局，否则会白送一个晋级。 */
    if ($side === 'A') $m['list'][$idx]['playerA'] = $uid;
    else               $m['list'][$idx]['playerB'] = $uid;
    $nA = $m['list'][$idx]['playerA'];
    $nB = $m['list'][$idx]['playerB'];
    if (($x['status'] ?? '') === 'bye') {
        if ($nA !== null && $nB !== null) {
            $m['list'][$idx]['status']  = 'pending';
            $m['list'][$idx]['winner']  = null;
            $m['list'][$idx]['decided'] = '';
            $m['list'][$idx]['note']    = '';
        } else {
            $m['list'][$idx]['winner']  = ($nA !== null) ? $nA : $nB;
            $m['list'][$idx]['decided'] = 'bye';
            $m['list'][$idx]['note']    = '轮空，自动晋级';
        }
    }
    if (!is_array($m['list'][$idx]['admin'])) $m['list'][$idx]['admin'] = [];
    $m['list'][$idx]['admin'][] = ['time' => $now, 'act' => 'swap_player',
        'text' => '换人：' . ($oldUid > 0 ? ('选手#' . $oldUid . ' → ') : '') . '选手#' . $uid . '（' . $nm($uid) . '）'];
    $m['list'][$idx]['updated'] = $now;

    /* 3) 战队全交叉赛：名册同步（把旧账号替换成新账号并去重） */
    if ($oldUid > 0 && isset($m['meta']['roster']) && is_array($m['meta']['roster'])) {
        foreach (['A', 'B'] as $tk) {
            if (!isset($m['meta']['roster'][$tk]) || !is_array($m['meta']['roster'][$tk])) continue;
            $nr = [];
            foreach ($m['meta']['roster'][$tk] as $ru) {
                if ((int)$ru === $oldUid) continue;
                if (!in_array((int)$ru, $nr, true)) $nr[] = (int)$ru;
            }
            if (!in_array($uid, $nr, true)) $nr[] = $uid;
            $m['meta']['roster'][$tk] = array_values($nr);
        }
    }

    if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
    audit_log('swap_player', $uid, 'M' . $mid . ' ' . $side . ' 方换人'
        . ($oldUid > 0 ? ('（' . $nm($oldUid) . ' → ' . $nm($uid) . '）') : ''));
    $msg = '已把 M' . $mid . ' 的 ' . $side . ' 方换成「' . $nm($uid) . '」';
    if ($voided) $msg .= '；其原签位：' . implode('、', $voided);
    else $msg .= '（该账号本轮没有其它签位，无需额外处理）';
    ok(['message' => $msg]);
}

/* ---------- 主办方仲裁：判定结果 ---------- */
if ($action === 'judge' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $matchId = (int)($body['match_id'] ?? 0);
    $winner = (int)($body['winner'] ?? 0);        // 胜者 uid
    $sw = (int)($body['score_winner'] ?? 0);      // 胜者胜场数（默认 = 胜场目标）
    $sl = (int)($body['score_loser'] ?? 0);       // 败者胜场数
    $reason = clean_str($body['reason'] ?? '', 300);

    $ev = load_event();
    $m = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) err('找不到该场比赛');
    $x = &$m['list'][$idx];
    if ($x['status'] === 'bye') err('轮空场次无需判定');
    if ((int)$x['playerA'] !== $winner && (int)$x['playerB'] !== $winner) {
        err('胜者必须是本场其中一位选手');
    }
    $ft = match_row_first_to($x, $ev);
    if ($sw <= 0) $sw = $ft;                       // 默认判定为胜者达成目标胜场
    if ($sl < 0) $sl = 0;
    if ($sw > $ft) $sw = $ft;
    if ($sl >= $ft) $sl = $ft - 1;                 // 败者最多 ft-1
    $isA = ((int)$x['playerA'] === $winner);

    $x['status'] = 'confirmed';
    $x['decided'] = 'admin';
    $x['winner'] = $winner;
    $x['scoreA'] = $isA ? $sw : $sl;
    $x['scoreB'] = $isA ? $sl : $sw;
    $x['note'] = '主办方判定：' . ($reason !== '' ? $reason : '手动仲裁');
    $x['admin'][] = '[' . now_str() . '] 主办方判定 选手 ' . $winner . ' 以 ' . $x['scoreA'] . ':' . $x['scoreB'] . ' 胜' . ($reason ? '（' . $reason . '）' : '');
    $x['updated'] = now_str();
    save_matches($m);
    on_match_settled($matchId);
    ok(['message' => '已判定并生成该场成绩，胜者晋级']);
}

/* ---------- 一键结算待上报（用于切换「胜者上报」后遗留的旧上报） ----------
 * 只处理 status=pending 且至少一方已上报的场次：
 *   · 双方上报一致          → 按一致结果判定通过
 *   · 双方上报不一致        → 标记争议，留待人工仲裁
 *   · 仅一方上报（胜者上报模式遗留）→ 上报称胜则其胜，称负则对手胜
 * 已出结果（confirmed/bye）与双方均未上报的场次不受影响。
 */
if ($action === 'auto_settle' && $method === 'POST') {
    need_admin();
    $ev = load_event();
    $m = load_matches();
    if (empty($m['list'])) err('当前没有对阵数据');
    $settled = 0;
    $disputed = 0;
    $settledIds = [];
    foreach ($m['list'] as $k => $x) {
        if (($x['status'] ?? '') !== 'pending') continue;
        $ra = $x['reportA'] ?? null;
        $rb = $x['reportB'] ?? null;
        if (!$ra && !$rb) continue;
        if ((int)$x['playerA'] <= 0 || (int)$x['playerB'] <= 0) continue;
        $ft = match_row_first_to($x, $ev);

        $winner = null;
        $dispute = false;
        if ($ra && $rb) {
            if ((int)$ra['wins'] === (int)$rb['opp'] && (int)$ra['opp'] === (int)$rb['wins']) {
                $winner = ((int)$ra['wins'] === $ft) ? (int)$x['playerA'] : (int)$x['playerB'];
                $sw = max((int)$ra['wins'], (int)$ra['opp']);
                $sl = min((int)$ra['wins'], (int)$ra['opp']);
            } else {
                $dispute = true;
            }
        } else {
            $rep = $ra ? $ra : $rb;
            $repUid = (int)$rep['uid'];
            if ((int)$rep['wins'] > (int)$rep['opp']) {
                $winner = $repUid;                     // 上报者称胜 → 其胜
            } else {
                $winner = ((int)$x['playerA'] === $repUid) ? (int)$x['playerB'] : (int)$x['playerA'];   // 称负 → 对手胜
            }
            $sw = max((int)$rep['wins'], (int)$rep['opp']);
            $sl = min((int)$rep['wins'], (int)$rep['opp']);
        }

        if ($dispute) {
            $m['list'][$k]['status'] = 'disputed';
            $m['list'][$k]['note'] = '一键结算：双方上报不一致，待人工仲裁';
            $m['list'][$k]['updated'] = now_str();
            $disputed++;
            continue;
        }
        $isA = ((int)$x['playerA'] === $winner);
        $m['list'][$k]['status'] = 'confirmed';
        $m['list'][$k]['decided'] = 'auto';
        $m['list'][$k]['winner'] = $winner;
        $m['list'][$k]['scoreA'] = $isA ? $sw : $sl;
        $m['list'][$k]['scoreB'] = $isA ? $sl : $sw;
        $m['list'][$k]['note'] = '一键结算：按已有上报自动判定';
        $m['list'][$k]['updated'] = now_str();
        $settled++;
        $settledIds[] = (int)$x['id'];
    }
    if (!$settled && !$disputed) err('没有可自动结算的场次（待定场次中没有任何一方上报）');
    if (!save_matches($m)) err('保存失败，请检查 data/ 写权限', 500);
    // 触发轮次推进检查（双败/分组赛自动推进；单败赛仍需手动「开启下一轮」）
    foreach ($settledIds as $sid) on_match_settled($sid);
    $msg = '一键结算完成：已判定 ' . $settled . ' 场';
    if ($disputed) $msg .= '，' . $disputed . ' 场双方上报不一致已标记争议（请人工仲裁）';
    ok(['message' => $msg, 'settled' => $settled, 'disputed' => $disputed]);
}

/* ---------- 主办方重置本场职业 Ban（选手可重新提交） ---------- */
if ($action === 'admin_ban_reset' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $matchId = (int)($body['match_id'] ?? 0);
    $m = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) err('找不到该场比赛');
    $x = &$m['list'][$idx];
    if (empty($x['ban'])) err('本场尚未提交 Ban，无需重置');
    if (in_array($x['status'], ['bye', 'confirmed'], true)) err('本场已结束，不能重置 Ban');
    $x['ban'] = ['A' => null, 'B' => null];
    $x['admin'][] = '[' . now_str() . '] 重置了本场职业 Ban（双方可重新提交）';
    $x['updated'] = now_str();
    save_matches($m);
    ok(['message' => '已重置本场职业 Ban，双方选手可重新提交']);
}

/* ---------- 主办方手动开启下一轮（当前轮全部出结果后，点击推进） ---------- */
if ($action === 'next_round' && $method === 'POST') {
    need_admin();
    $ev = load_event();
    $m  = load_matches();
    if (empty($m['list'])) err('还没有对阵：请先在「赛事设置」点击“生成 / 重抽第 1 轮对阵”');
    if ($ev['stage'] === 'finished') err('赛事已结束，无需再开启下一轮');

    // 战队全交叉净胜赛：全部场次同属第 1 轮，打完即结算，没有“下一轮”
    if (($ev['format'] ?? 'single') === 'vsroll') {
        ok(['message' => '战队全交叉净胜赛没有轮次推进：两队选手的 N×N 场全部打完后，系统按全员净胜自动判定胜负。']);
    }
    // 圆桌赛为“自动推进”，无需手动开启下一轮
    if (($ev['format'] ?? 'single') === 'roundtable') {
        ok(['message' => '圆桌赛已自动推进：各桌同步进行桌内双败，每桌决出 '
            . rt_qualify_text($ev) . ' 出线者；全部出线后自动开启出线赛段（单败）。无需手动操作。']);
    }
    // 双败 / 分组赛为“自动推进”，无需手动开启下一轮
    if (in_array($ev['format'] ?? 'single', ['double', 'grouped'], true)) {
        ok(['message' => ($ev['format'] === 'grouped')
            ? '分组赛已自动推进：每组打完小组赛（胜者组BO3/败者组BO1/小组决赛BO5）后自动进入下一组，各组出线后进入决赛日；无需手动操作。'
            : '双败赛制已自动推进：当前阶段全部出结果后，系统会自动开启下一阶段（胜者组/败者组交替）。无需手动操作。']);
    }
    /* 分段赛制：已转入双败阶段（运行态 double）→ 同样自动推进，无需手动开启下一轮 */
    if (($ev['format'] ?? 'single') === 'mixed' && ($m['meta']['format'] ?? 'single') === 'double') {
        ok(['message' => '分段赛制已进入【双败阶段】（前段单败已结束）：当前阶段全部出结果后，系统自动开启下一阶段（胜者组 / 败者组交替），无需手动操作。']);
    }

    $rounds = (int)$m['meta']['rounds'];
    $cur = (int)$ev['round'];
    if ($cur <= 0) $cur = 1;

    // 统计当前轮完成情况
    $total = 0; $done = 0;
    foreach ($m['list'] as $x) {
        if ((int)$x['round'] !== $cur) continue;
        $total++;
        if (in_array($x['status'], ['confirmed', 'bye'], true)) $done++;
    }
    if ($total > 0 && $done < $total) {
        err('第 ' . $cur . ' 轮还有 ' . ($total - $done) . ' 场未出结果（待开赛 / 等待上报 / 争议）。'
            . '请先对单方上报 / 弃权等场次进行「判定」，全部结束后再开启下一轮');
    }

    $beforeFmt = (string)($m['meta']['format'] ?? 'single');
    try_advance($m, $ev, $cur);

    // try_advance 已把推进结果写盘，这里重读最新状态再判断
    $ev  = load_event();
    $mm2 = load_matches();
    $afterFmt = (string)($mm2['meta']['format'] ?? 'single');
    if ($ev['stage'] === 'finished') {
        ok(['message' => '决赛成绩已锁定，冠军已产生，赛事收官']);
    }
    /* 分段赛制：本轮结束时正好触发「转入双败阶段」（运行态 single → double）。
       双败阶段没有「第 N 轮」概念（ev.round 会重置为 1），不能再用单败的轮次判断，
       否则推进其实已成功，却给前端返回失败 → 后台报错且不刷新页面。 */
    if ($beforeFmt === 'single' && $afterFmt === 'double') {
        $dbSize = (int)($mm2['meta']['dbSize'] ?? 0);
        ok(['message' => '第 ' . $cur . ' 轮成绩已锁定，已在本赛事内自动转入【双败阶段】'
            . ($dbSize > 0 ? '（' . $dbSize . ' 人）' : '') . '，选手端已可见']);
    }
    if ((int)$ev['round'] === $cur) {
        err('当前轮次尚未全部结束或已是最新一轮，无需重复开启');
    }
    ok(['message' => '第 ' . $cur . ' 轮成绩已锁定，已开启第 ' . (int)$ev['round'] . ' 轮对阵，选手端已可见']);
}

/* ---------- 主办方「重排下一轮」：把晋级者重新随机抽签、重新配对 ----------
 * 用途：单败赛制下，按签位自动推出的下一轮对阵可能出现同战队扎堆 / 强弱集中；
 *       主办方可以把该轮的全部晋级者重新随机抽签配对（含同战队规避）—— 赛程树从这一轮起重新展开。
 * 规则：
 *   · 只对「还没有产生任何成绩」的轮次生效：当前轮尚未开打 → 重排本轮；
 *     当前轮已全部结束 → 重排下一轮（相当于「开启下一轮」但换成重新抽签）。
 *   · 目标轮若已开打 / 有上报 → 拒绝重排。
 *   · 保留原先这一轮的场次编号（M 号）只换对手；并在 meta.redraw 标注「重新抽签轮次」，
 *     前端据此提示「树形连线自该轮起不再代表真实晋级路径，请用分轮列表查看」。
 */
if ($action === 'redraw_next' && $method === 'POST') {
    need_admin();
    $ev  = load_event();
    $m   = load_matches();
    $fmt = $ev['format'] ?? 'single';
    /* 分段赛制（mixed）：前段就是单败淘汰，同样支持「重排（重新抽签）」；
       只有已转入后段双败（运行态 double）时才不允许 */
    $runFmt = (string)($m['meta']['format'] ?? 'single');
    $canRedraw = ($fmt === 'single') || ($fmt === 'mixed' && $runFmt === 'single');
    if (!$canRedraw) {
        err('「重排 / 重新抽签」目前只支持单败赛制（双败 / 分组 / 圆桌为阶段自动推进，生成时已按同战队规避均匀铺开）。');
    }
    if (empty($m['list'])) err('还没有对阵：请先在「赛事设置」点击“生成 / 重抽第 1 轮对阵”');
    if (($ev['stage'] ?? '') === 'finished') err('赛事已结束，无需重排');

    $rounds = (int)($m['meta']['rounds'] ?? 0);
    $cur    = (int)($ev['round'] ?? 0);
    if ($cur <= 0) $cur = 1;

    $byRound = [];
    foreach ($m['list'] as $x) $byRound[(int)$x['round']][] = $x;
    ksort($byRound);

    $cleanRows = function ($rows) {                 // 全是「未开打、无上报」
        if (!$rows) return false;
        foreach ($rows as $x) {
            if (!empty($x['reportA']) || !empty($x['reportB'])) return false;
            if (($x['status'] ?? '') !== 'pending') return false;
        }
        return true;
    };
    $doneRows = function ($rows) {                   // 全部已出结果
        if (!$rows) return false;
        foreach ($rows as $x) { if (!in_array($x['status'] ?? '', ['confirmed', 'bye'], true)) return false; }
        return true;
    };

    $curRows = isset($byRound[$cur]) ? $byRound[$cur] : [];
    if ($cleanRows($curRows) && $cur > 1) {
        $target = $cur; $source = $cur - 1;         // 重排「当前这一轮」（还没开打）
    } elseif ($cleanRows($curRows) && $cur === 1) {
        err('第 1 轮请用「赛事设置 → 生成 / 重抽第 1 轮对阵」重新抽签');
    } else {
        if (!$curRows) err('第 ' . $cur . ' 轮还没有对阵数据');
        if (!$doneRows($curRows)) err('第 ' . $cur . ' 轮还有场次未出结果，全部结束后才能重排下一轮');
        $target = $cur + 1; $source = $cur;
    }
    if ($rounds > 0 && $target > $rounds) err('已经是最后一轮，没有可重排的下一轮');

    $tgtRows = isset($byRound[$target]) ? $byRound[$target] : [];
    if ($tgtRows && !$cleanRows($tgtRows)) {
        err('第 ' . $target . ' 轮已经开打 / 有上报，无法再重排；如需改动请先处理这一轮的成绩');
    }

    // 来源轮晋级者（按 pos 顺序）
    $srcRows = isset($byRound[$source]) ? $byRound[$source] : [];
    usort($srcRows, function ($a, $b) { return (int)$a['pos'] - (int)$b['pos']; });
    $winners = [];
    foreach ($srcRows as $x) { if ($x['winner'] !== null && (int)$x['winner'] > 0) $winners[] = (int)$x['winner']; }
    if (count($winners) < 2) err('第 ' . $source . ' 轮晋级人数不足 2 人，无法重排');

    // 重新抽签（同战队规避：把各战队均匀摊到整张签表）
    $cstat   = null;
    $winners = clan_shuffle_uids($winners, $cstat);

    $now   = now_str();
    $label = round_label($target, $rounds > 0 ? $rounds : (int)ceil(log(max(2, count($winners) * 2), 2)));
    $blank = function ($pos, $a, $b, $bye) use ($target, $label, $now) {
        return [
            'id' => 0, 'round' => $target, 'pos' => $pos, 'label' => $label,
            'playerA' => $a, 'playerB' => $b,
            'status' => $bye ? 'bye' : 'pending', 'winner' => $bye ? $a : null,
            'scoreA' => null, 'scoreB' => null, 'reportA' => null, 'reportB' => null,
            'decided' => $bye ? 'bye' : '', 'note' => $bye ? '轮空，自动晋级' : '',
            'admin' => [], 'time' => $now, 'updated' => $now,
        ];
    };
    $newRows = [];
    $pos = 0; $nW = count($winners);
    for ($i = 0; $i + 1 < $nW; $i += 2) $newRows[] = $blank(++$pos, $winners[$i], $winners[$i + 1], false);
    if ($nW % 2 === 1) $newRows[] = $blank(++$pos, $winners[$nW - 1], null, true);

    // 沿用目标轮原有场次编号（M 号稳定，避免选手端编号跳号）
    $oldIds = [];
    foreach ($tgtRows as $x) $oldIds[] = (int)$x['id'];
    sort($oldIds);
    foreach ($newRows as $i => $r) { if (isset($oldIds[$i])) $newRows[$i]['id'] = $oldIds[$i]; }

    $kept = [];
    foreach ($m['list'] as $x) { if ((int)$x['round'] !== $target) $kept[] = $x; }
    $m['list'] = array_merge($kept, $newRows);
    assign_new_ids($m);

    if (!isset($m['meta']['redraw']) || !is_array($m['meta']['redraw'])) $m['meta']['redraw'] = [];
    $m['meta']['redraw'][(string)$target] = $now;
    $m['meta']['redrawRounds'] = array_map('intval', array_keys($m['meta']['redraw']));

    if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
    if ($target !== $cur) { $ev['round'] = $target; $ev['stage'] = 'active'; save_event($ev); }

    ok(['message' => '已对「' . $label . '」重新抽签：' . $nW . ' 名晋级者重新配对成 ' . count($newRows) . ' 场，选手端已可见。'
        . clan_note(['clan' => $cstat]),
        'round' => $target, 'players' => $nW, 'matches' => count($newRows)]);
}

/* ---------- 单败赛「转入圆桌赛」：把已打完的预选签表接进圆桌赛制 ----------
 * 场景：赛事开局用单败打完预选（如 256→128→64→32），到 32 强改打圆桌赛制
 *       （4 桌 × 每桌若干人桌内双败，每桌出线 2 人 → 八强单败）。
 * 做法：把现有各轮签表原样转成圆桌赛的「预选赛段」（sec=pre / pool=W / pr=轮次），
 *       再接上「圆桌段 + 出线赛段」；赛制切为 roundtable 后，由 rt_advance 在预选打完的
 *       那一刻随机分桌（带同战队规避）并自动推进。
 * 说明：已有成绩全部保留、不重赛；原 matches.json 会先备份一份；只在单败赛制下可用。
 */
if ($action === 'to_roundtable' && $method === 'POST') {
    need_admin();
    $ev = load_event();
    $m  = load_matches();
    if (($ev['format'] ?? 'single') !== 'single') err('本赛事当前赛制不是单败，无需转入圆桌赛');
    if (($ev['stage'] ?? '') === 'finished') err('赛事已结束，无需转入圆桌赛');
    if (empty($m['list'])) err('还没有对阵：请先生成第 1 轮对阵再转入圆桌赛');

    /* 现有轮次 = 预选赛段 */
    $byRound = [];
    foreach ($m['list'] as $x) $byRound[(int)$x['round']][] = $x;
    ksort($byRound);
    $roundNums = array_keys($byRound);
    $preRounds = count($roundNums);
    $lastRound = (int)end($roundNums);
    $toSize    = count($byRound[$lastRound]);          // 预选出线人数 = 最后一轮胜者数
    if ($toSize < 2) err('当前晋级人数不足（' . $toSize . ' 人），无法转入圆桌赛');

    $cfg = rt_cfg($ev);
    $q   = max(1, min(2, (int)$cfg['qualify']));

    /* 圆桌段：T 桌（不超过晋级人数的一半） */
    $T = (int)$cfg['tables'];
    if ($T < 1) $T = 4;
    if ($toSize < $T * 2) $T = max(1, intdiv($toSize, 2));
    $T = max(1, min(8, $T));
    $base = intdiv($toSize, $T); $rem = $toSize % $T;

    $sections = [[
        'id' => 'pre', 'name' => '预选赛段', 'kind' => 'prelim',
        'size' => $toSize * 2, 'bsize' => $toSize * 2, 'toSize' => $toSize,
        'members' => [],
    ]];
    for ($g = 0; $g < $T; $g++) {
        $cnt = $base + ($g < $rem ? 1 : 0);
        $id  = RT_TABLE_NAMES[$g] ?? ('T' . ($g + 1));
        $sections[] = ['id' => $id, 'name' => $id . '桌', 'kind' => 'table', 'size' => $cnt, 'members' => []];
    }
    $finSize  = $T * $q;
    $hasFinal = $finSize >= 2;
    if ($hasFinal) $sections[] = ['id' => 'fin', 'name' => rt_fin_name($finSize), 'kind' => 'final', 'size' => $finSize, 'members' => []];

    /* 阶段：预选段严格按现有轮次生成（cards 取实际场次数，保证与保留的签表一致） */
    $preBo  = (int)($cfg['prelim']['rule']['bo'] ?? 3);
    $phases = [];
    foreach ($roundNums as $i => $rnum) {
        $cards  = count($byRound[$rnum]);
        $left   = $cards * 2;
        $isLast = ($i === $preRounds - 1);
        $phases[] = [
            'sec' => 'pre', 'pool' => 'W', 'pr' => $i + 1,
            'label' => '预选赛段 · ' . rt_prelim_round_label($left, $isLast, $toSize),
            'cards' => $cards, 'bo' => $preBo,
        ];
    }
    $tableRounds = 0;
    foreach ($sections as $sec) {
        $kind = $sec['kind'] ?? '';
        if ($kind !== 'table' && $kind !== 'final') continue;
        foreach (rt_section_phases($sec, $cfg) as $p) {
            $phases[] = $p;
            if ($kind === 'table') $tableRounds++;
        }
    }

    /* 现有签表行 → 圆桌赛预选段行（不改成绩，只补 sec/pool/pr/bo/label） */
    $labelByPr = [];
    foreach ($phases as $p) { if (($p['sec'] ?? '') === 'pre') $labelByPr[(int)$p['pr']] = $p['label']; }
    $prePlayers = [];
    $converted  = [];
    foreach ($m['list'] as $x) {
        $r = (int)$x['round'];
        foreach (['playerA', 'playerB'] as $k) { if ($x[$k] !== null) $prePlayers[(int)$x[$k]] = 1; }
        $x['sec']   = 'pre';
        $x['pool']  = 'W';
        $x['pr']    = $r;
        $x['bo']    = $preBo;
        $x['label'] = isset($labelByPr[$r]) ? $labelByPr[$r] : ('预选赛段 · 第 ' . $r . ' 轮');
        $converted[] = $x;
    }
    $m['list'] = $converted;
    $sections[0]['size']  = count($prePlayers);
    $sections[0]['bsize'] = count($byRound[$roundNums[0]]) * 2;

    /* meta 切换为圆桌赛结构 */
    $m['meta']['format']       = 'roundtable';
    $m['meta']['sections']     = $sections;
    $m['meta']['phases']       = $phases;
    $m['meta']['hasFinal']     = $hasFinal;
    $m['meta']['rounds']       = count($phases);
    $m['meta']['prelimRounds'] = $preRounds;
    $m['meta']['tableRounds']  = $tableRounds;
    $m['meta']['finSize']      = $finSize;
    $m['meta']['qualify']      = $q;
    $planCards = 0;
    foreach ($phases as $ph) $planCards += (int)($ph['cards'] ?? 0);
    $m['seq'] = max((int)($m['seq'] ?? 0), $planCards);

    /* 事件：切换赛制并回写分段分界（供按阶段取赛制） */
    $ev['format'] = 'roundtable';
    $ev['stage']  = 'active';
    $rt = is_array($ev['roundtable'] ?? null) ? $ev['roundtable'] : [];
    $rt['prelimRounds'] = $preRounds;
    $rt['tableRounds']  = $tableRounds;
    $rt['finSize']      = $finSize;
    $ev['roundtable']   = $rt;

    /* 备份 + 触发一次推进（预选已打完则立即随机分桌、开启各桌首轮） */
    @copy($GLOBALS['matchesFile'], $GLOBALS['tDir'] . '/matches-backup-' . date('Ymd-His') . '.json');
    $beforeCnt = count($m['list']);
    rt_advance($ev, $m, $cfg);
    $newCnt = count($m['list']) - $beforeCnt;

    if (!json_write($GLOBALS['matchesFile'], $m)) err('写入对阵数据失败，请检查赛事数据目录写权限', 500);
    if (!save_event($ev)) err('保存赛事状态失败，请检查赛事数据目录写权限', 500);

    $allDone = true;
    foreach ($byRound[$lastRound] as $x) {
        if (!in_array($x['status'] ?? '', ['confirmed', 'bye'], true)) { $allDone = false; break; }
    }
    $msg = '已转入【圆桌赛制】：预选赛段 ' . $preRounds . ' 轮原样保留。'
        . ($allDone
            ? '已随机分成 ' . $T . ' 桌（共 ' . $toSize . ' 人）的<b>排阵草稿</b>，每桌出线 ' . $q . ' 人，出线后进入 '
              . rt_fin_name($finSize) . ' 单败。请在「对阵与战绩」上方预览、按需点选手交换所在桌，'
              . '点<b>「确认发布」</b>后各桌才正式开赛（<b>发布前选手端看不到分桌</b>）。'
            : '等本轮（' . $toSize . ' 场）全部出结果后，系统会自动随机分成 ' . $T . ' 桌的<b>排阵草稿</b>；'
              . '届时请在「对阵与战绩」上方预览确认后再<b>发布</b>。')
        . ($newCnt > 0 ? '本次新开 ' . $newCnt . ' 场对阵。' : '');
    ok(['message' => $msg, 'tables' => $T, 'size' => $toSize, 'finSize' => $finSize, 'newMatches' => $newCnt,
        'rtDraft' => rt_draft_view($m, $ev)]);
}

/* ---------- 圆桌赛「分桌排阵」：草稿的 重新随机 / 手调保存 / 确认发布 ----------
 * 排阵草稿（meta.tableDraft）仅在后台可见，选手端不可见；确认发布才写入 meta.tableMembers、
 * 各桌正式开赛。三条动作共用同一段校验与落盘逻辑：
 *   rt_tables_shuffle —— 按晋级 / 参赛名单重新随机一份草稿；
 *   rt_tables_save    —— 保存后台手调后的分桌结果（body.tables = {A:[uid...], ...}）；
 *   rt_tables_publish —— 校验通过后发布：写 tableMembers、删草稿、rt_advance 开赛。
 */
if (($action === 'rt_tables_shuffle' || $action === 'rt_tables_save' || $action === 'rt_tables_publish') && $method === 'POST') {
    need_admin();
    $ev = load_event();
    $m  = load_matches();
    if (($m['meta']['format'] ?? '') !== 'roundtable') err('当前赛事不是圆桌赛制，无需分桌排阵');
    if (!rt_table_sections($m['meta'])) err('当前赛事没有圆桌段（未配置分桌）');
    $cfg = rt_cfg($ev);

    /* 重新随机：以晋级 / 参赛名单重排一份草稿 */
    if ($action === 'rt_tables_shuffle') {
        $src = rt_draft_source($m);
        if (!count($src)) err('晋级名单尚未确定（预选赛段未打完或人数不足），暂时无法排阵');
        $cstat = null;
        $m['meta']['tableDraft'] = rt_make_draft($src, $m['meta'], $cstat);
        if (!json_write($GLOBALS['matchesFile'], $m)) err('保存排阵草稿失败，请检查赛事数据目录写权限', 500);
        ok(['message' => '已重新随机分桌（<b>未发布</b>）。预览确认无误后点「确认发布」。' . clan_note(['clan' => $cstat]),
            'rtDraft' => rt_draft_view($m, $ev)]);
    }

    if (empty($m['meta']['tableDraft']) || !is_array($m['meta']['tableDraft'])) {
        err('没有待处理的排阵草稿，请点「重新随机分桌」生成');
    }

    /* 保存手调：body.tables = {A:[uid...], ...}（整份覆盖） */
    if ($action === 'rt_tables_save') {
        $body = req_json_body('排阵内容');
        $in   = is_array($body['tables'] ?? null) ? $body['tables'] : null;
        if (!$in) err('排阵内容缺失，请刷新后台页面重试');
        $new = [];
        foreach (rt_table_sections($m['meta']) as $s) {
            $new[$s['id']] = array_map('intval', (array)($in[$s['id']] ?? []));
        }
        rs_validate_draft($m, $new);
        $m['meta']['tableDraft'] = $new;
        if (!json_write($GLOBALS['matchesFile'], $m)) err('保存排阵草稿失败，请检查赛事数据目录写权限', 500);
        ok(['message' => '排阵调整已保存（<b>未发布</b>）', 'rtDraft' => rt_draft_view($m, $ev)]);
    }

    /* 确认发布：写正式分桌 → 删草稿 → 各桌开赛 */
    $draft = $m['meta']['tableDraft'];
    $pub = [];
    foreach (rt_table_sections($m['meta']) as $s) {
        $pub[$s['id']] = array_map('intval', (array)($draft[$s['id']] ?? []));
    }
    rs_validate_draft($m, $pub);
    @copy($GLOBALS['matchesFile'], $GLOBALS['tDir'] . '/matches-backup-' . date('Ymd-His') . '.json');
    $m['meta']['tableMembers'] = $pub;
    unset($m['meta']['tableDraft']);
    $before = count($m['list']);
    rt_advance($ev, $m, $cfg);
    assign_new_ids($m);
    $newCnt = count($m['list']) - $before;
    if (!json_write($GLOBALS['matchesFile'], $m)) err('发布排阵失败，请检查赛事数据目录写权限', 500);
    if (!save_event($ev)) err('保存赛事状态失败，请检查赛事数据目录写权限', 500);
    $tblN = count(rt_table_sections($m['meta']));
    ok(['message' => '已<b>发布排阵</b>：' . $tblN . ' 桌正式开赛，本次开启 ' . $newCnt . ' 场对阵。选手端现已可见分桌与对阵。',
        'tables' => $tblN, 'newMatches' => $newCnt]);
}

/* ---------- 打回重传（撤销双方/某方上报，允许重新填写） ---------- */
if ($action === 'rematch' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $matchId = (int)($body['match_id'] ?? 0);
    $reason = clean_str($body['reason'] ?? '数据有误，请重新上传', 300);
    $m = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) err('找不到该场比赛');
    $x = &$m['list'][$idx];
    if (!in_array($x['status'], ['pending', 'disputed'], true)) err('只有“待办/争议”场次可以打回重传');
    if ($x['reportA']) delete_report_shots($x['reportA']);
    if ($x['reportB']) delete_report_shots($x['reportB']);
    $x['reportA'] = null;
    $x['reportB'] = null;
    $x['status'] = 'pending';
    $x['note'] = '已打回：' . $reason;
    $x['admin'][] = '[' . now_str() . '] 打回重传：' . $reason;
    $x['updated'] = now_str();
    save_matches($m);
    ok(['message' => '已打回重传：' . $reason]);
}

/* ---------- 标记异议（撤销已通过的成绩） ---------- */
if ($action === 'reopen' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $matchId = (int)($body['match_id'] ?? 0);
    $reason = clean_str($body['reason'] ?? '主办方标记异议', 300);
    $m = load_matches();
    $idx = match_find($m, $matchId);
    if ($idx === -1) err('找不到该场比赛');
    $x = &$m['list'][$idx];
    if ($x['status'] !== 'confirmed') err('该场尚未通过成绩，无需撤销');
    // 若胜者已经进入下一轮且有赛果/有上报，禁止直接撤销（避免破坏对阵）
    $wid = (int)$x['winner'];
    $lo = ((int)$x['playerA'] === $wid) ? $x['playerB'] : $x['playerA'];
    $ev = load_event();
    if (in_array($ev['format'] ?? 'single', ['double', 'grouped', 'roundtable'], true)) {
        // 双败/分组/圆桌赛：任何已进入后续阶段的本场参与者，成绩都牵动整棵赛程树 → 不允许直接撤销
        foreach ($m['list'] as $y) {
            if ((int)$y['round'] <= (int)$x['round']) continue;
            $involved = ($y['playerA'] !== null && ((int)$y['playerA'] === $wid || (int)$y['playerA'] === (int)$lo)) ||
                        ($y['playerB'] !== null && ((int)$y['playerB'] === $wid || (int)$y['playerB'] === (int)$lo));
            if ($involved) {
                err('该赛制下此场选手已进入后续阶段，成绩牵动整棵赛程树，不能直接撤销。请用「判定」对相关场次人工纠正，或使用「重置赛事」。');
            }
        }
    } else {
        foreach ($m['list'] as $y) {
            if ((int)$y['round'] === (int)$x['round'] + 1 &&
                ($y['playerA'] !== null && (int)$y['playerA'] === $wid || $y['playerB'] !== null && (int)$y['playerB'] === $wid) &&
                ($y['reportA'] || $y['reportB'] || in_array($y['status'], ['confirmed', 'disputed'], true))) {
                err('该场胜者已进行下一轮比赛并产生数据，不能直接撤销。请直接对相关场次人工判定纠正。');
            }
        }
    }
    $x['status'] = 'disputed';
    $x['decided'] = '';
    $x['winner'] = null;
    $x['scoreA'] = null; $x['scoreB'] = null;
    $x['note'] = '主办方标记异议：' . $reason;
    $x['admin'][] = '[' . now_str() . '] 标记异议：' . $reason;
    $x['updated'] = now_str();
    save_matches($m);
    ok(['message' => '已撤销该场成绩并标记为异议，等待处理']);
}

/* ---------- 手动切换赛段（回退到报名阶段等） ---------- */
if ($action === 'stage_set' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $stage = (string)($body['stage'] ?? '');
    if (!in_array($stage, ['signup', 'active', 'finished'], true)) err('非法的赛段状态');
    $ev = load_event();
    $m = load_matches();
    if ($stage === 'signup') {
        // 回退前校验没有成绩数据
        foreach ($m['list'] as $x) {
            if ($x['reportA'] || $x['reportB'] || in_array($x['status'], ['confirmed', 'disputed'], true)) {
                err('已产生比赛数据，不能直接退回报名阶段');
            }
        }
        if (!json_write_matches_empty()) err('操作失败：无法清空对阵文件，请检查 data/ 写权限', 500);
        $ev['round'] = 0;
        $ev['champion'] = null;
    }
    $ev['stage'] = $stage;
    if (!save_event($ev)) err('操作失败：无法保存赛事状态，请检查 data/ 写权限', 500);
    ok(['message' => '赛段已切换为 ' . $stage]);
}

/* ---------- 重置赛事（清空报名与对阵，保留账号） ---------- */
if ($action === 'reset_event' && $method === 'POST') {
    need_admin();
    $ev = load_event();
    // 备份
    @copy($GLOBALS['playersFile'], $GLOBALS['tDir'] . '/players-backup-' . date('Ymd-His') . '.json');
    @copy($GLOBALS['matchesFile'], $GLOBALS['tDir'] . '/matches-backup-' . date('Ymd-His') . '.json');
    if (!json_write($GLOBALS['playersFile'], ['list' => []])) err('重置失败：无法清空报名名单，请检查 data/ 写权限', 500);
    if (!json_write_matches_empty()) err('重置失败：无法清空对阵文件，请检查 data/ 写权限', 500);
    // 清理上传截图
    if (is_dir($GLOBALS['upDir'])) {
        foreach (glob($GLOBALS['upDir'] . '/*') as $f) { if (is_file($f)) @unlink($f); }
    }
    $ev['stage'] = 'signup';
    $ev['round'] = 0;
    $ev['champion'] = null;
    if (!save_event($ev)) err('重置失败：无法保存赛事状态，请检查 data/ 写权限', 500);
    ok(['message' => '赛事已重置：报名与对阵已清空（原数据已备份为 *-backup-*.json），账号保留']);
}

/* ---------- 导出汇总 CSV ---------- */
if ($action === 'export' && $method === 'GET') {
    need_admin();
    $users = load_users();
    $players = load_players();
    $m = load_matches();
    $umap = users_map($users);
    $lines = [];
    $lines[] = '场次,轮次,选手A,战网A,选手B,战网B,状态,比分,胜者UID,判定方式,备注';
    foreach ($m['list'] as $x) {
        $pa = isset($umap[(int)$x['playerA']]) ? $umap[(int)$x['playerA']]['u'] : '轮空';
        $bb = $x['playerB'] !== null && isset($umap[(int)$x['playerB']]) ? $umap[(int)$x['playerB']]['u'] : '';
        $bt = function ($uid) use ($players) {
            foreach ($players['list'] as $r) { if ((int)$r['uid'] === (int)$uid) return $r['battletag']; }
            return '';
        };
        $lines[] = implode(',', [
            $x['id'], '第' . $x['round'] . '轮',
            '"' . $pa . '"', '"' . $bt($x['playerA']) . '"',
            '"' . $bb . '"', '"' . $bt($x['playerB']) . '"',
            $x['status'],
            ($x['scoreA'] !== null ? $x['scoreA'] . ':' . $x['scoreB'] : ''),
            $x['winner'] !== null ? $x['winner'] : '',
            $x['decided'],
            '"' . str_replace('"', '""', (string)$x['note']) . '"',
        ]);
    }
    header('Content-Type: text/csv; charset=utf-8');
    $slug = req_event_slug();
    header('Content-Disposition: attachment; filename="' . ($slug !== '' ? $slug : 'event') . '-matches-' . date('Ymd-His') . '.csv"');
    echo "\xEF\xBB\xBF" . implode("\r\n", $lines);
    exit;
}

/* ---------- 赛果总结 / 战报（公开：选手端与后台共用） ---------- */
if ($action === 'summary' && $method === 'GET') {
    $ev = load_event();
    $players = load_players();
    $m = load_matches();
    ok(build_event_summary($ev, $players, $m));
}

/* 下载 Markdown 战报 */
if ($action === 'summary_md' && $method === 'GET') {
    $ev = load_event();
    $players = load_players();
    $m = load_matches();
    $sum = build_event_summary($ev, $players, $m);
    $slug = req_event_slug();
    header('Content-Type: text/markdown; charset=utf-8');
    header('Content-Disposition: attachment; filename="' . ($slug !== '' ? $slug : 'event') . '-summary-' . date('Ymd-His') . '.md"');
    echo $sum['report'];
    exit;
}

/* ---------- 管理员账号管理 ---------- */
if ($action === 'admin_accounts' && $method === 'GET') {
    need_admin();
    $users = load_users();
    $out = [];
    foreach ($users['users'] as $u) {
        $out[] = [
            'id' => (int)$u['id'],
            'username' => $u['u'],
            'nick' => display_name($u),
            'reg' => $u['reg'] ?? '',
            'adm' => !empty($u['adm']),
        ];
    }
    ok(['users' => $out]);
}
if ($action === 'admin_set_admin' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    $username = clean_str($body['username'] ?? '', 24);
    $adm = !empty($body['adm']);
    if ($username === '') err('请填写要授权 / 取消的账号名');
    $users = load_users();
    $idx = null;
    foreach ($users['users'] as $i => $u) {
        if (mb_strtolower($u['u']) === mb_strtolower($username)) { $idx = $i; break; }
    }
    if ($idx === null) err('账号不存在：' . $username);
    $me = logged_uid();
    if (!$adm && $me !== null && (int)$users['users'][$idx]['id'] === $me) {
        err('不能取消自己当前账号的管理员权限，请先用其它管理员账号或管理密码登录后再操作');
    }
    if ($adm) {
        $users['users'][$idx]['adm'] = 1;
    } else {
        unset($users['users'][$idx]['adm']);
    }
    if (!json_write($GLOBALS['usersFile'], $users)) err('写入账号数据失败，请检查 data/ 目录写权限', 500);
    $name = $users['users'][$idx]['u'];
    ok(['message' => $adm ? ('已将账号「' . $name . '」设为管理员，之后可直接用该账号登录后台') : ('已取消账号「' . $name . '」的管理员权限')]);
}

/* ================= 站点级：同战队规避（抽签设置） ================= */

/* ---------- 读取配置 + 当前赛事的命中统计 ---------- */
if ($action === 'clan_state' && $method === 'GET') {
    need_admin();
    ok(['clan' => clan_view()]);
}

/* ---------- 保存配置（战队名清单 / 开关） ---------- */
if ($action === 'clan_save' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $cfg = load_clan();
    if (array_key_exists('enabled', $body)) $cfg['enabled'] = !empty($body['enabled']);
    /* 整段文本优先：每行一个战队名；「别名=正式名」的行表示别名归到该战队（例：酒屋=啤酒屋） */
    if (array_key_exists('text', $body)) {
        $names = []; $al = [];
        foreach (preg_split('/[\r\n]+/u', (string)$body['text']) as $line) {
            $line = trim($line);
            if ($line === '') continue;
            if (preg_match('/^(.+?)\s*(?:=>|->|=|＝|→)\s*(.+)$/u', $line, $m)) {
                $k = trim($m[1]); $v = trim($m[2]);
                if ($k !== '' && $v !== '') { $al[$k] = $v; continue; }
            }
            foreach (preg_split('/[,，、;；\t ]+/u', $line) as $one) {
                $one = trim($one);
                if ($one !== '') $names[] = $one;
            }
        }
        $cfg['names']   = $names;
        $cfg['aliases'] = $al;
        $cfg['text']    = (string)$body['text'];   // 原样存整段文本，保存后回显一字不差
    } elseif (array_key_exists('names', $body)) {
        $cfg['names'] = is_array($body['names'])
            ? $body['names']
            : preg_split('/[\r\n,，、;；\s]+/u', (string)$body['names']);
        $cfg['text']  = '';                        // 未给整段文本 → 交给 clan_norm 按清单反推
    }
    if (array_key_exists('aliases', $body) && is_array($body['aliases'])) {
        $cfg['aliases'] = $body['aliases'];
        if (!array_key_exists('text', $body)) $cfg['text'] = '';
    }
    $cfg['updated'] = now_str();
    if (!save_clan($cfg)) err('保存失败，请检查 data/ 目录写权限', 500);
    $cfg = load_clan();      // 归一后再取一次（别名对应的正式名会被自动补进清单）
    $v = clan_view();
    $hit = 0;
    foreach ($v['probe'] as $p) { if ($p['count'] > 0) $hit++; }
    $alTxt = '';
    foreach ($cfg['aliases'] as $k => $t1) $alTxt .= ($alTxt ? '、' : '') . $k . '→' . $t1;
    ok([
        'message' => '已保存 ' . count($cfg['names']) . ' 个战队名' . ($alTxt ? '（别名 ' . $alTxt . '）' : '')
            . '，' . ($cfg['enabled'] ? '抽签时规避同战队' : '已关闭规避')
            . '；当前赛事「' . $v['event']['name'] . '」已通过 ' . $v['total'] . ' 人中命中 ' . ($v['total'] - $v['none']) . ' 人'
            . '（' . $hit . ' 个战队名有对应选手）。下次「生成 / 重抽对阵」时生效。',
        'clan' => $v,
    ]);
}

/* ================= 微信登录 / 绑定 ================= */

/* ---------- 微信登录可用性 + 当前账号绑定状态 ---------- */
if ($action === 'wx_status' && $method === 'GET') {
    $cfg = wx_cfg();
    $out = [
        'enabled'    => wx_enabled(),
        'wechatOnly' => !empty($cfg['wechat_only']),
        'inWx'       => wx_is_wechat(),
        'bound'      => false,
        'wxnick'     => '',
        'wxtime'     => '',
    ];
    $uid = logged_uid();
    if ($uid) {
        $u = find_user_by_id(load_users(), $uid);
        if ($u) {
            $w = wx_user_wx($u);
            $out['bound']  = $w['bound'];
            $out['wxnick'] = $w['nick'];
            $out['wxtime'] = $w['time'];
        }
    }
    ok($out);
}

/* ---------- 待绑定的微信身份（wx_bind.html 用） ---------- */
if ($action === 'wx_pending' && $method === 'GET') {
    $p = wx_pending_get();
    if (!$p) ok(['pending' => false]);
    ok([
        'pending' => true,
        'nick'    => isset($p['nick']) ? (string)$p['nick'] : '',
        'openid'  => substr((string)$p['openid'], 0, 6) . '***' . substr((string)$p['openid'], -4),
        'left'    => max(0, 1800 - (time() - (int)$p['time'])),
    ]);
}

/* ---------- 微信未绑定：用已有账号（用户名 + 密码）登录并完成绑定 ---------- */
if ($action === 'wx_bind_login' && $method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $username = clean_str($body['username'] ?? '', 24);
    $password = (string)($body['password'] ?? '');

    $p = wx_pending_get();
    if (!$p) err('微信授权已失效，请重新点击「微信登录」', 400);
    if ($username === '' || $password === '') err('请输入用户名和密码', 400);

    $users = load_users();
    $u = find_user_by_name($users, $username);
    if (!$u || !password_verify($password, $u['p'])) err('用户名或密码错误', 401);

    $idx = wx_index_by_id($users, (int)$u['id']);
    if ($idx === -1) err('账号不存在，请重新登录', 401);

    $other = wx_index_by_wx($users, $p['openid'], isset($p['unionid']) ? $p['unionid'] : '');
    if ($other !== -1 && (int)$users['users'][$other]['id'] !== (int)$u['id']) {
        err('该微信已绑定账号「' . wx_display_name($users['users'][$other]) . '」，请直接微信登录或先解绑', 400);
    }

    wx_attach($users, $idx, $p['openid'], isset($p['unionid']) ? $p['unionid'] : '', isset($p['nick']) ? $p['nick'] : '');
    if (!wx_save_users($users)) err('写入账号数据失败，请检查 data/ 目录写权限', 500);
    wx_pending_clear();
    wx_login_as($users['users'][$idx]);

    ok([
        'uid'     => (int)$u['id'],
        'nick'    => display_name($users['users'][$idx]),
        'message' => '绑定成功，以后可直接微信一键登录',
    ]);
}

/* ---------- 微信未绑定：注册新账号并绑定 ---------- */
if ($action === 'wx_register_bind' && $method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    $p = wx_pending_get();
    if (!$p) err('微信授权已失效，请重新点击「微信登录」', 400);

    $nickname = clean_str($body['nickname'] ?? '', 20);
    $contact  = clean_str($body['contact'] ?? '', 200);
    $username = clean_str($body['username'] ?? '', 24);
    $password = (string)($body['password'] ?? '');

    if ($nickname === '') err('请填写昵称（昵称用于赛场上公开显示，请勿使用手机号）', 400);
    if ($username !== '' && (!preg_match('/^[\p{L}\p{N}_\-]+$/u', $username) || mb_strlen($username) < 2)) {
        err('用户名需为 2 个以上字符，仅可包含中英文、数字、下划线与连字符', 400);
    }
    if ($password !== '' && strlen($password) < 6) err('密码至少 6 位（也可留空，由系统生成随机密码）', 400);

    $users = load_users();
    if ($username === '') {
        // 自动生成不重复的登录名
        do {
            $username = 'wx_' . substr(md5(uniqid('', true) . (string)$p['openid']), 0, 10);
        } while (find_user_by_name($users, $username));
    } elseif (find_user_by_name($users, $username)) {
        err('该用户名已被注册，请换一个', 400);
    }
    if ($password === '') $password = bin2hex(function_exists('random_bytes') ? random_bytes(12) : md5(uniqid('', true)));

    $uid = (int)$users['seq'] + 1;
    $users['seq'] = $uid;
    $users['users'][] = [
        'id'      => $uid,
        'u'       => $username,
        'p'       => password_hash($password, PASSWORD_DEFAULT),
        'nick'    => $nickname,
        'contact' => $contact,
        'reg'     => now_str(),
        'wxid'    => $p['openid'],
        'wxu'     => isset($p['unionid']) ? $p['unionid'] : '',
        'wxnick'  => isset($p['nick']) ? $p['nick'] : '',
        'wxt'     => now_str(),
    ];
    $idx = count($users['users']) - 1;
    if (!wx_save_users($users)) err('写入用户数据失败，请检查 data/ 目录写权限', 500);
    wx_pending_clear();
    wx_login_as($users['users'][$idx]);

    ok([
        'uid'      => $uid,
        'username' => $username,
        'nick'     => $nickname,
        'autoPwd'  => !empty($body['password']) ? false : true,
        'message'  => '注册成功，已绑定当前微信',
    ]);
}

/* ---------- 解除微信绑定 ---------- */
if ($action === 'wx_unbind' && $method === 'POST') {
    $uid = need_login();
    $users = load_users();
    $idx = wx_index_by_id($users, $uid);
    if ($idx === -1) err('账号不存在，请重新登录', 401);
    if (empty($users['users'][$idx]['wxid'])) err('当前账号尚未绑定微信', 400);
    wx_detach($users, $idx);
    if (!wx_save_users($users)) err('写入账号数据失败，请检查 data/ 目录写权限', 500);
    ok(['message' => '已解除微信绑定，之后请使用用户名 + 密码登录']);
}

/* ================= 抽奖：主办方 ================= */

/* ---------- 抽奖全量数据（配置 + 抽签号 + 开奖记录）：round_id 指定轮次，缺省为当前轮次 ---------- */
if ($action === 'lottery_state' && $method === 'GET') {
    need_admin();
    $ev = load_event(); $players = load_players(); $m = load_matches();
    $cfg = load_lottery(lottery_req_round_id());
    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    ok(['lottery' => lottery_admin_view($cfg, $tickets)]);
}

/* ---------- 新增轮次（沿用当前轮的号码规则，奖项与抽签号全新） ---------- */
if ($action === 'lottery_round_add' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $fd = lottery_read_file();

    $r = lottery_round_default();
    /* 号码规则类设置从指定轮次（缺省当前轮）继承，省得每轮重填 */
    $srcId = (int)($body['from_id'] ?? 0);
    if ($srcId <= 0) $srcId = (int)($body['round_id'] ?? 0);
    if ($srcId <= 0) $srcId = (int)$fd['activeId'];
    $si = lottery_round_index($fd, $srcId);
    if ($si >= 0) {
        $src = $fd['rounds'][$si];
        foreach (['baseTickets', 'maxTickets', 'noRepeat', 'showTickets', 'bonus', 'claimMode', 'claimPick', 'numberMax', 'autoFill'] as $k) {
            if (array_key_exists($k, $src)) $r[$k] = $src[$k];
        }
    }
    $fd['seq'] = (int)$fd['seq'] + 1;
    $r['id']    = $fd['seq'];
    $title = clean_str($body['title'] ?? '', 40);
    $r['title'] = $title !== '' ? $title : ('第 ' . (count($fd['rounds']) + 1) . ' 轮抽奖');
    $fd['rounds'][]  = $r;
    $fd['activeId']  = $r['id'];
    if (!lottery_write_file($fd)) err('保存失败，请检查赛事数据目录写权限', 500);

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $cfg = load_lottery($r['id']);
    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    ok([
        'message' => '已新增轮次「' . $r['title'] . '」，请设置奖项与开奖时间（抽签号从零开始）',
        'lottery' => lottery_admin_view($cfg, $tickets),
    ]);
}

/* ---------- 切换「当前轮次」（选手端展示的那一轮） ---------- */
if ($action === 'lottery_round_activate' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $fd = lottery_read_file();
    $id = (int)($body['round_id'] ?? 0);
    if (lottery_round_index($fd, $id) < 0) err('轮次不存在');
    $fd['activeId'] = $id;
    if (!lottery_write_file($fd)) err('保存失败，请检查赛事数据目录写权限', 500);

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $cfg = load_lottery($id);
    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    ok([
        'message' => '已把「' . $cfg['title'] . '」设为当前轮次，选手端将展示这一轮',
        'lottery' => lottery_admin_view($cfg, $tickets),
    ]);
}

/* ---------- 删除轮次（至少保留一轮） ---------- */
if ($action === 'lottery_round_del' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $fd = lottery_read_file();
    $id = (int)($body['round_id'] ?? 0);
    $i  = lottery_round_index($fd, $id);
    if ($i < 0) err('轮次不存在');
    if (count($fd['rounds']) <= 1) err('至少要保留一个轮次');
    $title = (string)$fd['rounds'][$i]['title'];
    array_splice($fd['rounds'], $i, 1);
    if ((int)$fd['activeId'] === $id) {
        $fd['activeId'] = (int)$fd['rounds'][max(0, $i - 1)]['id'];
    }
    if (!lottery_write_file($fd)) err('保存失败，请检查赛事数据目录写权限', 500);

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $cfg = load_lottery($fd['activeId']);
    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    ok([
        'message' => '已删除轮次「' . $title . '」',
        'lottery' => lottery_admin_view($cfg, $tickets),
    ]);
}

/* ---------- 保存抽奖设置 ---------- */
if ($action === 'lottery_save' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $cfg = load_lottery(lottery_req_round_id($body));

    $cfg['enabled']     = !empty($body['enabled']);
    $cfg['noRepeat']    = array_key_exists('noRepeat', $body) ? !empty($body['noRepeat']) : $cfg['noRepeat'];
    $cfg['showTickets'] = array_key_exists('showTickets', $body) ? !empty($body['showTickets']) : $cfg['showTickets'];
    /* 未提交的字段保持原值，避免局部更新把已有配置重置成默认值 */
    if (array_key_exists('title', $body))       $cfg['title']       = clean_str($body['title'], 40) ?: '赛后抽奖';
    if (array_key_exists('note', $body))        $cfg['note']        = clean_str($body['note'], 300);
    if (array_key_exists('baseTickets', $body)) $cfg['baseTickets'] = max(0, min(50, (int)$body['baseTickets']));
    if (array_key_exists('maxTickets', $body))  $cfg['maxTickets']  = max(0, min(50, (int)$body['maxTickets']));   // 0 = 不限制
    /* 额外抽签号规则（全部后台可配） */
    if (array_key_exists('crownBonus', $body))       $cfg['crownBonus']       = max(0, min(50, (int)$body['crownBonus']));
    if (array_key_exists('streamTableBonus', $body)) $cfg['streamTableBonus'] = max(0, min(50, (int)$body['streamTableBonus']));
    if (array_key_exists('streamTableSide', $body)) {
        $side = (string)($body['streamTableSide'] ?? 'both');
        $cfg['streamTableSide'] = in_array($side, ['both', 'host'], true) ? $side : 'both';
    }
    /* 号码分配 / 开奖时间 */
    if (array_key_exists('drawAt', $body)) {
        $raw = str_replace('T', ' ', trim((string)$body['drawAt']));   // 兼容 datetime-local 的 "2026-09-25T21:00"
        $raw = trim($raw);
        if ($raw !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/', $raw)) {
            err('开奖时间格式不正确，请用日期时间选择器选择');
        }
        if ($raw !== '' && @strtotime($raw) === false) {
            err('开奖时间不是有效的日期时间，请重新选择');
        }
        $cfg['drawAt'] = clean_str($raw, 30);
    }
    if (array_key_exists('numberMax', $body)) $cfg['numberMax'] = max(10, min(999999, (int)$body['numberMax']));
    if (array_key_exists('autoFill', $body))  $cfg['autoFill']  = !empty($body['autoFill']);
    if (array_key_exists('claimPick', $body)) {
        $cp = (string)($body['claimPick'] ?? 'both');
        $cfg['claimPick'] = in_array($cp, ['random', 'manual', 'both'], true) ? $cp : 'both';
    }
    /* 切换领号模式（auto <-> claim）时清空已领号码，避免与新模式不匹配 */
    $resetClaims = !empty($body['clearClaims']);
    if (array_key_exists('claimMode', $body)) {
        $newMode = (($body['claimMode'] ?? '') === 'claim') ? 'claim' : 'auto';
        if ($newMode !== $cfg['claimMode']) $resetClaims = true;
        $cfg['claimMode'] = $newMode;
    }
    if ($resetClaims) $cfg['claims'] = [];

    /* 战绩激励档位（未提交则保持原值） */
    if (array_key_exists('bonus', $body) && is_array($body['bonus'])) {
        $bonus = [];
        foreach (lottery_tiers() as $t) {
            $v = isset($body['bonus'][$t['key']]) ? (int)$body['bonus'][$t['key']] : 0;
            $bonus[$t['key']] = max(0, min(20, $v));
        }
        $cfg['bonus'] = $bonus;
    }

    /* 奖项（未提交则保持原值）：为新增项分配自增 id，已有 id 保持不变以维持开奖记录关联 */
    if (array_key_exists('prizes', $body) && is_array($body['prizes'])) {
        $prizes = [];
        $usedId = [];
        $maxId  = 0;
        foreach ($body['prizes'] as $p) {
            if (!is_array($p)) continue;
            $name = clean_str($p['name'] ?? '', 60);
            if ($name === '') continue;
            $id = (int)($p['id'] ?? 0);
            if ($id <= 0 || isset($usedId[$id])) $id = 0;
            if ($id > 0) $usedId[$id] = true;
            $prizes[] = ['id' => $id, 'name' => $name, 'count' => max(1, min(200, (int)($p['count'] ?? 1)))];
            if ($id > $maxId) $maxId = $id;
        }
        foreach ($prizes as $i => $p) {
            if ((int)$p['id'] === 0) { $maxId++; $prizes[$i]['id'] = $maxId; }
        }
        $cfg['prizes'] = $prizes;

        /* 奖项被删除时，其开奖记录一并移除 */
        $alive = [];
        foreach ($prizes as $p) $alive[(int)$p['id']] = true;
        $cfg['draws'] = array_values(array_filter($cfg['draws'], function ($d) use ($alive) {
            return isset($alive[(int)$d['prizeId']]);
        }));
    }

    /* 手动号数（未提交则保持原值；提交时空值表示改回按规则自动计算） */
    if (array_key_exists('manual', $body) && is_array($body['manual'])) {
        $manual = [];
        foreach ($body['manual'] as $k => $v) {
            $uid = (int)$k;
            if ($uid <= 0) continue;
            if ($v === null || $v === '') continue;
            $manual[$uid] = max(0, min(50, (int)$v));
        }
        $cfg['manual'] = $manual;
    }

    /* 名单型额外号（未提交则保持原值）：{uid: {n, label}}，n<=0 视为移除 */
    if (array_key_exists('extra', $body) && is_array($body['extra'])) {
        $cfg['extra'] = [];
        foreach ($body['extra'] as $k => $v) {
            $uid = (int)$k;
            if ($uid <= 0) continue;
            $n = is_array($v) ? (int)($v['n'] ?? 0) : (int)$v;
            $n = max(0, min(50, $n));
            if ($n <= 0) continue;
            $label = is_array($v) ? clean_str($v['label'] ?? '', 20) : '';
            $cfg['extra'][$uid] = ['n' => $n, 'label' => $label];
        }
    }

    /* 皇冠名单（本场赛事单独配置）：写入 event.json，未提交则保持原值 */
    if (array_key_exists('crowns', $body) && is_array($body['crowns'])) {
        $crowns = [];
        foreach ($body['crowns'] as $v) {
            $uid = (int)(is_array($v) ? ($v['uid'] ?? 0) : $v);
            if ($uid > 0 && !in_array($uid, $crowns, true)) $crowns[] = $uid;
        }
        $ev = load_event();
        $ev['crowns'] = $crowns;
        if (!save_event($ev)) err('保存皇冠名单失败，请检查赛事数据目录写权限', 500);
    }

    if (!save_lottery($cfg)) err('保存失败，请检查赛事数据目录写权限', 500);

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    ok(['message' => '抽奖设置已保存', 'lottery' => lottery_admin_view($cfg, $tickets, $ev)]);
}

/* ---------- 开奖（按奖项，覆盖式重开） ---------- */
if ($action === 'lottery_draw' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $cfg = load_lottery(lottery_req_round_id($body));

    $pid = (int)($body['prize_id'] ?? 0);
    $prize = null;
    foreach ($cfg['prizes'] as $p) { if ((int)$p['id'] === $pid) { $prize = $p; break; } }
    if (!$prize) err('奖项不存在，请先在奖项设置中添加并保存');

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    $tmap = [];
    foreach ($tickets as $t) $tmap[(int)$t['uid']] = $t;

    /* claim 模式：开奖前给还没领号的选手自动补号（避免漏号失去机会） */
    if (($cfg['claimMode'] ?? 'auto') === 'claim' && !empty($cfg['autoFill'])) {
        if (lottery_autofill_claims($cfg, $tickets) > 0) save_lottery($cfg);
    }

    /* 覆盖式开奖：先移除该奖项旧记录，再统计其余奖项的已中奖者 */
    $draws = array_values(array_filter($cfg['draws'], function ($d) use ($pid) {
        return (int)$d['prizeId'] !== $pid;
    }));
    $exclude = [];
    if (!empty($cfg['noRepeat'])) {
        foreach ($draws as $d) {
            foreach ((array)($d['winners'] ?? []) as $w) $exclude[] = (int)$w['uid'];
        }
    }
    $exclude = array_values(array_unique($exclude));

    /* 号码池（号码 → uid）；「不重复中奖」时先剔除已中奖者的号码 */
    $np    = lottery_number_pool($tickets, $cfg);
    $owner = $np['owner'];
    $pool  = [];
    foreach ($np['pool'] as $n) {
        $u = isset($owner[$n]) ? (int)$owner[$n] : 0;
        if ($u > 0 && in_array($u, $exclude, true)) continue;
        $pool[] = (int)$n;
    }
    if (!$pool) err('没有可参与抽奖的号码：请确认已有选手通过报名且抽签号大于 0（或关闭「不重复中奖」）');

    $need = (int)($body['count'] ?? 0);
    if ($need <= 0) $need = max(1, (int)$prize['count']);
    $seen = [];
    $uniq = 0;
    foreach ($pool as $n) {
        $u = isset($owner[$n]) ? (int)$owner[$n] : 0;
        if ($u > 0 && !isset($seen[$u])) { $seen[$u] = true; $uniq++; }
    }
    $note = '';
    if ($need > $uniq) { $need = $uniq; $note = '（可抽人数不足，已按实际人数开奖）'; }

    $seed = random_int(1, 2147483646);
    mt_srand($seed);
    $picked = lottery_pick_by_number($owner, $pool, $need);

    $winners = [];
    foreach ($picked as $p) {
        $u = (int)$p['uid'];
        $t = isset($tmap[$u]) ? $tmap[$u] : null;
        $winners[] = [
            'uid'       => $u,
            'nick'      => $t ? $t['nick'] : ('选手#' . $u),
            'battletag' => $t ? $t['battletag'] : '',
            'tickets'   => $t ? (int)$t['tickets'] : 0,
            'number'    => (int)$p['number'],
        ];
    }

    $cfg['seq'] = (int)$cfg['seq'] + 1;
    $draws[] = [
        'id'        => $cfg['seq'],
        'prizeId'   => $pid,
        'prizeName' => (string)$prize['name'],
        'count'     => $need,
        'seed'      => $seed,
        'poolSize'  => count($pool),
        'pool'      => array_map('intval', $pool),
        'owners'    => $owner,          // 号码 => uid：让开奖记录独立可复核（不对外公开）
        'excluded'  => $exclude,
        'at'        => now_str(),
        'winners'   => $winners,
    ];
    $cfg['draws'] = $draws;
    if (!save_lottery($cfg)) err('写入抽奖数据失败，请检查赛事数据目录写权限', 500);

    $names = [];
    foreach ($winners as $w) $names[] = $w['nick'] . '（' . $w['number'] . ' 号）';
    ok([
        'message' => '「' . $prize['name'] . '」开奖完成：' . implode('、', $names) . $note,
        'lottery' => lottery_admin_view($cfg, $tickets),
    ]);
}

/* ---------- 清空开奖记录（可按单个奖项；round_id 指定轮次） ---------- */
if ($action === 'lottery_reset' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $cfg = load_lottery(lottery_req_round_id($body));
    $pid = (int)($body['prize_id'] ?? 0);
    $clrClaims = !empty($body['clear_claims']);
    if ($clrClaims) $cfg['claims'] = [];
    if ($pid > 0) {
        $cfg['draws'] = array_values(array_filter($cfg['draws'], function ($d) use ($pid) {
            return (int)$d['prizeId'] !== $pid;
        }));
    } elseif (!$clrClaims) {
        $cfg['draws'] = [];
    }
    if (!save_lottery($cfg)) err('写入抽奖数据失败，请检查赛事数据目录写权限', 500);

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    $msg = $clrClaims ? '已清空全部已领号码'
        : ($pid > 0 ? '已清空该奖项的开奖记录' : '已清空全部开奖记录');
    ok(['message' => $msg, 'lottery' => lottery_admin_view($cfg, $tickets)]);
}

/* ---------- 领取抽签号（选手端：claim 模式） ---------- */
if ($action === 'lottery_claim' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    $cfg = load_lottery(lottery_req_round_id($body));
    if (empty($cfg['enabled'])) err('本场抽奖尚未开启');
    if (($cfg['claimMode'] ?? 'auto') !== 'claim') err('本场抽奖由系统自动分配抽签号，无需领取');
    if (lottery_locked($cfg)) err('「' . $cfg['title'] . '」的抽签号已锁定（已到开奖时间或已开奖），不能再领取');

    $ev = load_event(); $players = load_players(); $m = load_matches();

    $isPlayer = false;
    foreach ($players['list'] as $p) {
        if ((int)$p['uid'] === $uid && ($p['status'] ?? '') === 'approved') { $isPlayer = true; break; }
    }
    if (!$isPlayer) err('仅已通过报名的选手可以领取抽签号');

    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    $quota = 0;
    foreach ($tickets as $t) { if ((int)$t['uid'] === $uid) { $quota = (int)$t['tickets']; break; } }
    if ($quota <= 0) err('你当前没有可领取的抽签号');

    $have = lottery_numbers_of($cfg, $uid);
    $left = $quota - count($have);
    if ($left <= 0) err('你已经领满 ' . $quota . ' 个抽签号了');

    $max  = max(10, min(999999, (int)$cfg['numberMax']));
    $used = lottery_used_numbers($cfg);
    $pick = (string)$cfg['claimPick'];

    $want = [];
    foreach ((array)($body['numbers'] ?? []) as $n) {
        $n = (int)$n;
        if ($n > 0) $want[] = $n;
    }

    $new = [];
    if ($want) {
        if ($pick === 'random') err('本场抽签号由系统随机抽取，不能自己指定号码');
        $want = array_values(array_unique($want));
        if (count($want) > $left) err('你最多还能领 ' . $left . ' 个抽签号');
        foreach ($want as $n) {
            if ($n > $max) err('号码需在 1 - ' . $max . ' 之间');
            if (isset($used[$n])) err($n . ' 号已经被别人领走了，请换一个');
            $new[] = $n;
        }
    } else {
        if ($pick === 'manual') err('请在输入框里填写你想选的号码');
        for ($i = 0; $i < $left; $i++) {
            $n = lottery_pick_free_number($used, $max);
            if ($n <= 0) break;
            $used[$n] = true;
            $new[] = $n;
        }
    }
    if (!$new) err('没有可分配的号码了，请联系主办方');

    sort($new);
    $all = array_values(array_unique(array_merge($have, $new)));
    sort($all);
    $cfg['claims'][$uid] = ['numbers' => $all, 'at' => now_str()];
    if (!save_lottery($cfg)) err('写入抽奖数据失败，请检查赛事数据目录写权限', 500);

    ok([
        'message' => '领取成功！你在「' . $cfg['title'] . '」的抽签号：' . implode('、', $new),
        'numbers' => $new,
        'mine'    => $all,
        'left'    => max(0, $quota - count($all)),
        'round_id'=> (int)$cfg['id'],
    ]);
}

/* ---------- 部署自检（GET ?action=bot_ver）----------
 * 用于确认服务器已更新到本版本文件：浏览器直接访问即可。
 */
if ($action === 'bot_ver' && $method === 'GET') {
    ok([
        'ver'     => '20260927-1',
        'actions' => ['lottery_claim_for', 'lottery_release'],
        'time'    => now_str(),
    ]);
}

/* ---------- 主办方代选手领号（远程代领：主办方后台/机器人，管理员鉴权） ----------
 * POST ?action=lottery_claim_for&e={slug}
 * body: { uid: 选手uid, numbers?: [可选号码], round_id?: 轮次 }
 * 说明：逻辑与选手自助领号 lottery_claim 完全一致，只是把「当前登录用户」换成 body.uid，
 *       并要求管理员权限。用于主办方在群里替选手远程领号。
 */
if ($action === 'lottery_claim_for' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    $uid = (int)($body['uid'] ?? 0);
    if ($uid <= 0) err('缺少 uid 参数');

    $cfg = load_lottery(lottery_req_round_id($body));
    if (empty($cfg['enabled'])) err('本场抽奖尚未开启');
    if (($cfg['claimMode'] ?? 'auto') !== 'claim') err('本场抽奖由系统自动分配抽签号，无需领取');
    if (lottery_locked($cfg)) err('「' . $cfg['title'] . '」的抽签号已锁定（已到开奖时间或已开奖），不能再领取');

    $ev = load_event(); $players = load_players(); $m = load_matches();

    $isPlayer = false;
    foreach ($players['list'] as $p) {
        if ((int)$p['uid'] === $uid && ($p['status'] ?? '') === 'approved') { $isPlayer = true; break; }
    }
    if (!$isPlayer) err('该成员不是已通过报名的选手');

    $u    = find_user_by_id(load_users(), $uid);
    $nick = $u ? display_name($u) : ('#' . $uid);

    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    $quota = 0;
    foreach ($tickets as $t) { if ((int)$t['uid'] === $uid) { $quota = (int)$t['tickets']; break; } }
    if ($quota <= 0) err('该选手当前没有可领取的抽签号');

    $have = lottery_numbers_of($cfg, $uid);
    $left = $quota - count($have);
    if ($left <= 0) err('该选手已经领满 ' . $quota . ' 个抽签号了');

    $max  = max(10, min(999999, (int)$cfg['numberMax']));
    $used = lottery_used_numbers($cfg);
    $pick = (string)$cfg['claimPick'];

    $want = [];
    foreach ((array)($body['numbers'] ?? []) as $n) {
        $n = (int)$n;
        if ($n > 0) $want[] = $n;
    }

    $new = [];
    if ($want) {
        if ($pick === 'random') err('本场抽签号由系统随机抽取，不能指定号码');
        $want = array_values(array_unique($want));
        if (count($want) > $left) err('该选手最多还能领 ' . $left . ' 个抽签号');
        foreach ($want as $n) {
            if ($n > $max) err('号码需在 1 - ' . $max . ' 之间');
            if (isset($used[$n])) err($n . ' 号已经被别人领走了，请换一个');
            $new[] = $n;
        }
    } else {
        if ($pick === 'manual') err('本场需要指定号码，请在 numbers 里给出');
        for ($i = 0; $i < $left; $i++) {
            $n = lottery_pick_free_number($used, $max);
            if ($n <= 0) break;
            $used[$n] = true;
            $new[] = $n;
        }
    }
    if (!$new) err('没有可分配的号码了，请联系主办方');

    sort($new);
    $all = array_values(array_unique(array_merge($have, $new)));
    sort($all);
    $cfg['claims'][$uid] = ['numbers' => $all, 'at' => now_str()];
    if (!save_lottery($cfg)) err('写入抽奖数据失败，请检查赛事数据目录写权限', 500);

    ok([
        'message' => $nick . ' 的抽签号：' . implode('、', $new),
        'nick'    => $nick,
        'uid'     => $uid,
        'numbers' => $new,
        'mine'    => $all,
        'left'    => max(0, $quota - count($all)),
        'round_id'=> (int)$cfg['id'],
    ]);
}

/* ---------- 主办方撤销签号（远程撤销：机器人/后台，管理员鉴权） ----------
 * POST ?action=lottery_release&e={slug}
 * body: { uid: 选手uid, numbers?: [只撤销这些号码]（不传则撤销该选手全部签号）, round_id?: 轮次 }
 * 用途：领错号 / 测试后回滚 / 需要重发时。
 */
if ($action === 'lottery_release' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    $uid = (int)($body['uid'] ?? 0);
    if ($uid <= 0) err('缺少 uid 参数');

    $cfg = load_lottery(lottery_req_round_id($body));
    if (lottery_locked($cfg)) err('「' . $cfg['title'] . '」的抽签号已锁定（已到开奖时间或已开奖），不能再撤销');

    $u    = find_user_by_id(load_users(), $uid);
    $nick = $u ? display_name($u) : ('#' . $uid);
    $have = lottery_numbers_of($cfg, $uid);
    if (!$have) err($nick . ' 当前没有已领取的签号');

    $want = [];
    foreach ((array)($body['numbers'] ?? []) as $n) {
        $n = (int)$n;
        if ($n > 0) $want[] = $n;
    }

    if ($want) {
        $keep = [];
        foreach ($have as $n) { if (!in_array((int)$n, $want, true)) $keep[] = $n; }
        $removed = array_values(array_diff($have, $keep));
    } else {
        $keep = [];
        $removed = $have;
    }

    sort($keep);
    if ($keep) {
        $cfg['claims'][$uid] = ['numbers' => $keep, 'at' => now_str()];
    } else {
        unset($cfg['claims'][$uid]);
    }
    if (!save_lottery($cfg)) err('写入抽奖数据失败，请检查赛事数据目录写权限', 500);

    ok([
        'message' => $nick . ' 已撤销签号：' . implode('、', $removed),
        'nick'    => $nick,
        'uid'     => $uid,
        'removed' => array_values($removed),
        'left'    => $keep,
    ]);
}

/* ---------- 抽奖结果（公开：选手端 / 小程序） ----------
 * 只返回「当前轮次」（activeId 优先，未开启则回退到最近一个已开启的轮次）；
 * 其它已开奖的轮次作为 history 一并返回，供选手端折叠展示「往期开奖结果」。 */
if ($action === 'lottery_view' && $method === 'GET') {
    $fd   = lottery_read_file();
    $cur  = lottery_player_round($fd);
    $cfg  = $cur ? $cur : lottery_round_default();
    $rid  = (int)($cfg['id'] ?? 0);
    if ($rid > 0) $GLOBALS['lotteryActiveId'] = $rid;

    /* 历史轮次：除当前轮外，凡是已经开过奖的轮次都列出来 */
    $history = [];
    foreach ($fd['rounds'] as $r) {
        if ((int)$r['id'] === $rid || empty($r['draws'])) continue;
        $byDraw = [];
        foreach ($r['draws'] as $d) $byDraw[(int)$d['prizeId']] = $d;
        $hps = []; $hat = '';
        foreach ($r['prizes'] as $p) {
            $d = isset($byDraw[(int)$p['id']]) ? $byDraw[(int)$p['id']] : null;
            if (!$d) continue;
            if (!$hat || (string)$d['at'] > $hat) $hat = (string)$d['at'];
            $hps[] = [
                'id'      => (int)$p['id'],
                'name'    => (string)$p['name'],
                'count'   => max(1, (int)$p['count']),
                'at'      => (string)($d['at'] ?? ''),
                'seed'    => (int)($d['seed'] ?? 0),
                'winners' => lottery_draw_view($d)['winners'],
            ];
        }
        if (!$hps) continue;
        $history[] = [
            'id'     => (int)$r['id'],
            'title'  => (string)$r['title'],
            'note'   => (string)$r['note'],
            'drawAt' => (string)$r['drawAt'],
            'at'     => $hat,
            'prizes' => $hps,
        ];
    }

    if (empty($cfg['enabled'])) ok(['lottery' => null, 'history' => $history]);

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $tickets = lottery_tickets($ev, $players, $m, $cfg);
    $byPrize = [];
    foreach ($cfg['draws'] as $d) $byPrize[(int)$d['prizeId']] = $d;

    $prizes = [];
    $anyDrawn = false;
    foreach ($cfg['prizes'] as $p) {
        $pid = (int)$p['id'];
        $d = isset($byPrize[$pid]) ? $byPrize[$pid] : null;
        if ($d) $anyDrawn = true;
        $prizes[] = [
            'id'      => $pid,
            'name'    => (string)$p['name'],
            'count'   => max(1, (int)$p['count']),
            'at'      => $d ? (string)($d['at'] ?? '') : '',
            'seed'    => $d ? (int)($d['seed'] ?? 0) : 0,
            'winners' => $d ? lottery_draw_view($d)['winners'] : [],
        ];
    }

    $np = lottery_number_pool($tickets, $cfg);
    $claimed = 0;
    foreach ($tickets as $t) if (!empty($np['byUid'][(int)$t['uid']])) $claimed++;

    $out = [
        'id'          => $rid,          // 当前轮次 id（领号时回传）
        'title'       => (string)$cfg['title'],
        'note'        => (string)$cfg['note'],
        'prizes'      => $prizes,
        'baseTickets' => (int)$cfg['baseTickets'],
        'maxTickets'  => (int)$cfg['maxTickets'],
        'bonus'       => $cfg['bonus'],
        'tiers'       => lottery_tiers(),
        'drawn'       => $anyDrawn,
        'players'     => count($tickets),
        /* 号码分配与开奖时间（选手端展示倒计时 / 抽签入口用） */
        'drawAt'      => (string)$cfg['drawAt'],
        'drawAtTs'    => lottery_draw_at_ts($cfg),
        'claimMode'   => (string)$cfg['claimMode'],
        'claimPick'   => (string)$cfg['claimPick'],
        'numberMax'   => (int)$cfg['numberMax'],
        'locked'      => lottery_locked($cfg),
        'numberCount' => count($np['pool']),
        'claimed'     => $claimed,
        'crowns'      => array_keys(ev_crowns($ev)),   // 皇冠名单（昵称旁显示 👑）
        'crownBonus'  => (int)$cfg['crownBonus'],
        'streamTableBonus' => (int)$cfg['streamTableBonus'],
        'my'          => null,
    ];

    /* 我的抽签号（两种模式通用：auto 由规则派生，claim 由领取记录） */
    $uid = logged_uid();
    if ($uid) {
        $quota = 0; $isPlayer = false;
        foreach ($tickets as $t) {
            if ((int)$t['uid'] === (int)$uid) { $quota = (int)$t['tickets']; $isPlayer = true; break; }
        }
        $mine = isset($np['byUid'][(int)$uid]) ? $np['byUid'][(int)$uid] : [];
        $myRow = null;
        foreach ($tickets as $t) { if ((int)$t['uid'] === (int)$uid) { $myRow = $t; break; } }
        $out['my'] = [
            'uid'     => (int)$uid,
            'player'  => $isPlayer,
            'quota'   => $quota,
            'numbers' => array_map('intval', $mine),
            'left'    => max(0, $quota - count($mine)),
            'crown'     => lottery_is_crown($ev, $uid),
            'extra'     => $myRow ? (int)$myRow['extra'] : 0,
            'streamCnt' => $myRow ? (int)$myRow['streamCnt'] : 0,
            'breakdown' => $myRow ? (string)$myRow['breakdown'] : '',
        ];
    }

    if (!empty($cfg['showTickets'])) {
        $out['tickets'] = array_map(function ($t) use ($np) {
            $uid2 = (int)$t['uid'];
            return [
                'uid' => $uid2, 'nick' => $t['nick'], 'record' => $t['record'],
                'rank' => (int)$t['rank'], 'tier' => $t['tier'], 'tickets' => (int)$t['tickets'],
                'crown' => !empty($t['crown']),
                'extra' => (int)$t['extra'],
                'streamCnt' => (int)$t['streamCnt'],
                'breakdown' => (string)($t['breakdown'] ?? ''),
                'numbers' => isset($np['byUid'][$uid2]) ? array_map('intval', $np['byUid'][$uid2]) : [],
            ];
        }, $tickets);
    }
    ok(['lottery' => $out, 'history' => $history]);
}

/* ================= 八强：交牌表 + 个人照片 + 空降擂主 + 冠军挑战赛 =================
 * 数据文件：data/events/{slug}/decklists.json
 *   { seq, list: [ {uid, role, decks:[{cls}], note, avatar, status, reason, at, decidedAt} ] }
 * 配置写在 event.json：
 *   deck     { enabled, openMode:auto|manual, openManual, requireAvatar, publicDecks, count }
 *   defender { uid, title, note }                     空降擂主（站内账号，可自己提交）
 *   final    { active, aUid, bUid, bestOf, banCount, bansA, bansB, scoreA, scoreB, winner, note, decidedAt }
 * 真冠军：final.winner 存在时 event.champion 以它为准，原始分组冠军存 event.bracketChampion。
 */

/* 职业白名单复用上方 hs_classes()（11 个职业，顺序稳定），牌表 = 职业下拉 + 套数 */

function deck_default_cfg() {
    return [
        'enabled'       => false,
        'openMode'      => 'auto',     // auto = 八强产生即开放 / manual = 手动开关
        'openManual'    => false,
        'requireAvatar' => true,       // 必须上传个人照片
        'requireCode'   => false,      // 每套是否必填卡组代码（默认关闭；开启后选手须粘贴套牌码）
        'requireShot'   => true,       // 每套必须上传卡组截图
        'publicDecks'   => true,       // 旧字段：牌表公示开关（现由「阶段选手是否全部提交」统一控制，见 deck_gate()）
        'count'         => 4,          // 提交几套（默认取该赛事 deckCount）
        'size'          => 8,          // 提交阶段人数：8 = 八强 / 4 = 四强 / 2 = 决赛（决定谁需要交牌表）
        'forceOpen'     => false,      // 主办方强制解锁：无需等全部提交即可公示
        'waived'        => [],         // 无需提交名单（弃权 / 退赛 / 轮空），不计入必交人数
        'force'         => [],         // 强制「必须提交」名单：即使他没有本场报名记录也计入必交人数（如空降擂主）
    ];
}

/** 本场交牌表配置（含默认值收敛） */
function deck_cfg($ev) {
    $c = deck_default_cfg();
    foreach ((array)($ev['deck'] ?? []) as $k => $v) { if (array_key_exists($k, $c)) $c[$k] = $v; }
    $c['enabled']       = !empty($c['enabled']);
    $c['openMode']      = ($c['openMode'] === 'manual') ? 'manual' : 'auto';
    $c['openManual']    = !empty($c['openManual']);
    $c['requireAvatar'] = !empty($c['requireAvatar']);
    $c['requireCode']   = !empty($c['requireCode']);   // 每套是否必填卡组代码（按赛事开关）
    $c['requireShot']   = !empty($c['requireShot']);
    $c['publicDecks']   = !empty($c['publicDecks']);
    $c['count'] = max(1, min(11, (int)$c['count']));
    // 只有「没显式配置过套数」时才跟随赛事「每方自备职业数」：
    // 清风杯圆桌段自备 2 职业、八强却要交 4 套，套数必须能单独覆盖
    if (!isset($ev['deck']['count']) && !empty($ev['deckCount'])) {
        $c['count'] = max(1, min(11, (int)$ev['deckCount']));
    }
    // 提交阶段人数：只允许 2 / 4 / 8 / 16（对应 决赛 / 四强 / 八强 / 十六强），默认八强
    $sz = (int)$c['size'];
    if (!in_array($sz, [2, 4, 8, 16], true)) $sz = 8;
    $c['size'] = $sz;
    // 统一解锁状态相关：强制解锁开关 + 无需提交名单（弃权 / 退赛 / 轮空，uid 去重）
    $c['forceOpen'] = !empty($c['forceOpen']);
    $waived = [];
    foreach ((array)$c['waived'] as $u) {
        $u = (int)$u;
        if ($u > 0) $waived[$u] = $u;
    }
    $c['waived'] = array_values($waived);
    $force = [];
    foreach ((array)($c['force'] ?? []) as $u) {
        $u = (int)$u;
        if ($u > 0 && !isset($waived[$u])) $force[$u] = $u;      // 同一人两个名单冲突时以「无需提交」为准
    }
    $c['force'] = array_values($force);
    $c['classes'] = hs_classes();
    return $c;
}

/** 阶段人数 → 中文阶段名（8 = 八强 / 4 = 四强 / 2 = 决赛 / 16 = 十六强） */
function deck_stage_name($n) {
    $n = (int)$n;
    if ($n <= 2)  return '决赛';
    if ($n <= 4)  return '四强';
    if ($n <= 8)  return '八强';
    if ($n <= 16) return '十六强';
    return '出线赛段';
}

/** 某阶段 uid：取最早一轮「参赛人数 ≤ size」的对阵参赛者（未产生时返回空）。
 *  例：size=8 → 八强（打进四分之一决赛的 8 人）；size=4 → 四强（半决赛的 4 人）。 */
function final_uids($m, $size = 8) {
    if (empty($m['list'])) return [];
    $size = max(2, (int)$size);
    $by = [];
    foreach ($m['list'] as $x) {
        $r = (int)($x['round'] ?? 0);
        if ($r <= 0) continue;
        foreach (['playerA', 'playerB'] as $k) {
            $u = (int)($x[$k] ?? 0);
            if ($u > 0) $by[$r][$u] = true;
        }
    }
    ksort($by);
    foreach ($by as $r => $set) {
        if (count($set) <= $size) return array_keys($set);
    }
    return [];
}

/** 八强 uid（历史兼容，等价 final_uids($m, 8)） */
function top8_uids($m) {
    return final_uids($m, 8);
}

/** 本场交牌表「应提交阶段」的 uid：按赛事配置 size（八强 / 四强 …） */
function deck_stage_uids($ev, $m) {
    $cfg = deck_cfg($ev);
    return final_uids($m, (int)($cfg['size'] ?? 8));
}

/** 空降擂主（站内账号） */
function defender_of($ev) {
    $d = (array)($ev['defender'] ?? []);
    return [
        'uid'   => (int)($d['uid'] ?? 0),
        'title' => (string)($d['title'] ?? '空降擂主'),
        'note'  => (string)($d['note'] ?? ''),
    ];
}

/** 冠军挑战赛（擂主 vs 分组冠军） */
function final_of($ev) {
    $def = [
        'active' => false, 'aUid' => 0, 'bUid' => 0, 'bestOf' => 5, 'banCount' => 1,
        'bansA' => [], 'bansB' => [], 'scoreA' => null, 'scoreB' => null,
        'winner' => 0, 'note' => '', 'decidedAt' => '',
    ];
    foreach ((array)($ev['final'] ?? []) as $k => $v) { if (array_key_exists($k, $def)) $def[$k] = $v; }
    $def['active']   = !empty($def['active']);
    $def['aUid']     = (int)$def['aUid'];
    $def['bUid']     = (int)$def['bUid'];
    $def['winner']   = (int)$def['winner'];
    $def['bestOf']   = max(1, min(9, (int)$def['bestOf']));
    $def['banCount'] = max(0, min(3, (int)$def['banCount']));
    $def['bansA']    = array_values((array)$def['bansA']);
    $def['bansB']    = array_values((array)$def['bansB']);
    return $def;
}

function load_decks() {
    $d = json_read($GLOBALS['deckFile'], null);
    if (!is_array($d)) $d = [];
    $d['seq']  = (int)($d['seq'] ?? 0);
    if (!isset($d['list']) || !is_array($d['list'])) $d['list'] = [];
    return $d;
}
function save_decks($d) {
    $dir = dirname($GLOBALS['deckFile']);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    return json_write($GLOBALS['deckFile'], $d);
}

/**
 * decklists.json 的「加锁 → 读 → 改 → 写」原子更新（供并发提交使用，保证已交人数统计准确）。
 * 旧写法是「无锁读 → 单独加锁整体覆盖」：两人同时提交时，后一个请求会拿自己读到旧副本
 * 覆盖掉前一个刚写入的记录，导致已交人数少算、解锁状态判断出错。
 * 回调返回数组 = 写入并返回该数组；返回 null = 放弃写入（本函数返回 null）。
 */
function deck_file_update($fn) {
    $file = $GLOBALS['deckFile'];
    $dir  = dirname($file);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    $fp = @fopen($file, 'c+');
    if (!$fp) return null;
    $out = null;
    if (flock($fp, LOCK_EX)) {
        rewind($fp);
        $d = json_decode((string)stream_get_contents($fp), true);
        if (!is_array($d)) $d = [];
        $d['seq'] = (int)($d['seq'] ?? 0);
        if (!isset($d['list']) || !is_array($d['list'])) $d['list'] = [];
        $next = call_user_func($fn, $d);
        if (is_array($next)) {
            ftruncate($fp, 0);
            rewind($fp);
            fwrite($fp, json_encode($next, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
            fflush($fp);
            $out = $next;
        }
        flock($fp, LOCK_UN);
    }
    fclose($fp);
    return $out;
}

/** 某账号已提交牌表里的职业列表（去重、按提交顺序）；没提交返回 []。
 *  用途：职业 Ban 的候选只能来自「对方已提交的职业」（双方先各自交牌、互相公开后再 Ban 掉其中一个）。 */
function deck_classes_of($uid, $d = null) {
    if (!is_array($d)) $d = load_decks();
    $i = deck_find($d, (int)$uid);
    if ($i < 0) return [];
    $out = []; $seen = [];
    foreach ((array)($d['list'][$i]['decks'] ?? []) as $dk) {
        $c = (string)(is_array($dk) ? ($dk['cls'] ?? '') : $dk);
        if ($c === '' || isset($seen[$c])) continue;
        $seen[$c] = true;
        $out[] = $c;
    }
    return $out;
}

function deck_find($d, $uid) {
    foreach ($d['list'] as $i => $r) { if ((int)$r['uid'] === (int)$uid) return $i; }
    return -1;
}

/** 同一槽位（前缀）只保留 $keep 这一张图，把重复上传留下的其它图删掉 */
function deck_files_drop($prefix, $keep) {
    foreach ((array)glob($GLOBALS['upDir'] . '/' . $prefix . '*') as $p) {
        if (basename($p) !== (string)$keep) @unlink($p);
    }
}

/* 空降擂主只提交「牌表 + 个人风采照片」（牌表弹窗里的 avatar），不参与「选手介绍卡」，
   即不在这里挂卡、也不单独审核。 */

/** 是否已开放提交：开启 + （自动：八强已产生 / 手动：开关打开） */
function deck_is_open($cfg, $top8) {
    if (empty($cfg['enabled'])) return false;
    return ($cfg['openMode'] === 'manual') ? !empty($cfg['openManual']) : count($top8) > 0;
}

/**
 * 【统一解锁状态】八强交牌表 与 八强选手卡 共用同一判定（不要分别判断）。
 *
 * 规则：只有当「八强全部应提交选手都提交」后，才对非管理员、非本人公开。
 *   · 应提交人数 requiredCount = 八强选手 + 空降擂主 − 已排除者
 *     已排除：① 主办方标记「无需提交」（弃权 / 退赛 / 轮空）
 *             ② 报名被驳回、报名已作废（slot=out，弃赛/被顶替）
 *   · 已提交人数 submittedCount = 应提交选手中「已有提交记录」的人数
 *     （pending / approved / rejected 都算已提交，避免"被驳回后重新提交"导致人数掉下解锁线）
 *   · unlocked = 主办方强制解锁(forceOpen) 或 submittedCount >= requiredCount
 *   · 交牌表功能未启用时不解锁门禁（unlocked=true，保持既有行为，不影响其它赛事）
 *
 * @return array 统一状态：unlocked / submittedCount / requiredCount / mySubmitted / ...
 */
function deck_gate($ev, $m, $players, $myUid = 0, $d = null) {
    $cfg  = deck_cfg($ev);
    $top8 = deck_stage_uids($ev, $m);
    $def  = defender_of($ev);
    if (!is_array($d)) $d = load_decks();

    /* 角色集合：八强选手 + 空降擂主 */
    $role = [];
    foreach ($top8 as $u) $role[(int)$u] = 'player';
    if ($def['uid'] > 0) $role[(int)$def['uid']] = 'defender';

    /* 主办方手工标记「无需提交」 */
    $waived = [];
    foreach ((array)($cfg['waived'] ?? []) as $u) {
        $u = (int)$u;
        if ($u > 0 && isset($role[$u])) $waived[$u] = '主办方已标记无需提交（弃权 / 退赛 / 轮空）';
    }
    /* 主办方手工标记「必须提交」：盖过下面的自动判定（例如没报名本场的空降擂主） */
    $forced = [];
    foreach ((array)($cfg['force'] ?? []) as $u) {
        $u = (int)$u;
        if ($u > 0 && isset($role[$u]) && !isset($waived[$u])) $forced[$u] = true;
    }

    /* 拆分：应提交 required / 已排除 excluded */
    $required = [];
    $excluded = [];
    foreach ($role as $u => $r) {
        $u = (int)$u;
        $why = '';
        if (isset($waived[$u])) {
            $why = $waived[$u];
        } elseif (isset($forced[$u])) {
            $why = '';                                     // 强制需提交：不再按报名数据排除
        } else {
            $reg = find_reg_by_uid($players, $u);
            if (!$reg)                                    $why = '无本场报名记录';
            elseif (($reg['status'] ?? '') === 'rejected') $why = '报名被驳回';
            elseif (slot_of($reg) === 'out')               $why = '报名已作废（弃赛 / 被顶替）';
        }
        if ($why !== '') {
            /* byManual：这条排除是「主办方手动标记」的，不是数据自动判定的（前端据此给不同按钮） */
            $excluded[] = isset($waived[$u])
                ? ['uid' => $u, 'role' => $r, 'reason' => $why, 'byManual' => true]
                : ['uid' => $u, 'role' => $r, 'reason' => $why];
            continue;
        }
        $required[$u] = $r;
    }

    /* 统计已提交人数（每个 uid 只看是否已有记录） */
    $submitted = 0; $pend = 0; $appr = 0; $rej = 0;
    $myRole = ''; $myStatus = 'none';
    foreach ($required as $u => $r) {
        $i  = deck_find($d, $u);
        $st = ($i >= 0) ? (string)($d['list'][$i]['status'] ?? '') : '';
        if (in_array($st, ['pending', 'approved', 'rejected'], true)) {
            $submitted++;
            if ($st === 'pending')       $pend++;
            elseif ($st === 'approved')  $appr++;
            else                         $rej++;
        }
        if ($u === (int)$myUid) { $myRole = $r; $myStatus = ($st !== '') ? $st : 'none'; }
    }

    $requiredCount = count($required);
    $force         = !empty($cfg['forceOpen']);
    $enabled       = !empty($cfg['enabled']);
    $unlocked      = !$enabled ? true : ($force || $submitted >= $requiredCount);

    return [
        'enabled'        => $enabled,
        'unlocked'       => $unlocked,
        'forceOpen'      => $force,
        'submittedCount' => $submitted,
        'requiredCount'  => $requiredCount,
        'pendingCount'   => $pend,
        'approvedCount'  => $appr,
        'rejectedCount'  => $rej,
        'missingCount'   => max(0, $requiredCount - $submitted),
        'mySubmitted'    => ($myRole !== '' && $myStatus !== 'none'),
        'myRole'         => $myRole,
        'myStatus'       => $myStatus,
        'waived'         => array_map('intval', array_keys($waived)),
        'forced'         => array_map('intval', array_keys($forced)),
        'excluded'       => $excluded,
        'required'       => array_map('intval', array_keys($required)),
    ];
}

/** 交牌表公示用的「最佳成绩 / 比赛宣言」
 *  —— 这两项就存在交牌表记录里（decklists.json → rec.best / rec.motto），随「八强交牌表」一起审核、公示。
 *  兼容旧数据：「选手卡」功能已下线，之前存在选手卡（players.json → card）里的同名字段，
 *  在选手还没重新提交牌表之前先沿用过来（读时兜底），他下次提交就会写进交牌表记录。
 *  返回：['best','motto','status'(牌记录状态),'from'(deck|card|''),'reason','at'] */
function deck_text_of($uid, $players, $rec = null) {
    $best = ''; $motto = ''; $from = '';
    if (is_array($rec) && (array_key_exists('best', $rec) || array_key_exists('motto', $rec))) {
        $best  = (string)($rec['best'] ?? '');
        $motto = (string)($rec['motto'] ?? '');
        $from  = 'deck';
    } else {
        $i = reg_by_uid_index((array)$players, (int)$uid);
        if ($i >= 0) {
            $c = card_of($players['list'][$i]);
            if ($c['best'] !== '' || $c['motto'] !== '') {
                $best = (string)$c['best']; $motto = (string)$c['motto']; $from = 'card';
            }
        }
    }
    $st = (is_array($rec) ? (string)($rec['status'] ?? '') : '');
    return ['best' => $best, 'motto' => $motto, 'from' => $from,
            'status' => ($st !== '') ? $st : 'none',
            'reason' => is_array($rec) ? (string)($rec['reason'] ?? '') : '',
            'at'     => is_array($rec) ? (string)($rec['at'] ?? '') : ''];
}

/** 八强 / 擂主 的提交与展示数据（公开；管理员可见全部状态与未公示牌表） */
function deck_view_all($ev, $players, $m, $umap, $myUid = 0) {
    $cfg  = deck_cfg($ev);
    $adm  = is_admin();
    $top8 = deck_stage_uids($ev, $m);
    $def  = defender_of($ev);
    $fin  = final_of($ev);
    $open = deck_is_open($cfg, $top8);

    $role = [];
    foreach ($top8 as $u) $role[(int)$u] = 'player';
    if ($def['uid'] > 0) $role[$def['uid']] = 'defender';

    $d = load_decks();
    /* 【统一解锁状态】交牌表与八强选手卡共用同一份判断（见 deck_gate）；未解锁只放行管理员与本人 */
    $gate = deck_gate($ev, $m, $players, $myUid, $d);
    $canPublic = !empty($gate['unlocked']);

    $subs = [];
    foreach ($d['list'] as $r) {
        $u = (int)$r['uid'];
        if (!isset($role[$u])) continue;
        $st   = (string)($r['status'] ?? 'pending');
        $mine = ($u === (int)$myUid);
        $tx   = deck_text_of($u, $players, $r);          // 最佳成绩 / 比赛宣言（来自选手卡）
        /* 他人牌表：必须「八强全部提交（或主办方强制解锁）」且该份已通过审核 */
        $shown = $adm || $mine || ($canPublic && $st === 'approved');
        $subs[] = [
            'uid'       => $u,
            'nick'      => isset($umap[$u]) ? display_name($umap[$u]) : ('选手#' . $u),
            'role'      => $role[$u],
            'mine'      => $mine,
            'decks'     => $shown ? array_values((array)($r['decks'] ?? [])) : [],
            'note'      => $shown ? (string)($r['note'] ?? '') : '',
            /* 展示信息（最佳成绩 / 比赛宣言）：跟着牌表一起审核、一起公示（$shown 里已含「管理员/本人可见」） */
            'best'      => $shown ? $tx['best'] : '',
            'motto'     => $shown ? $tx['motto'] : '',
            'textStatus' => $tx['status'],
            'textFrom'   => $tx['from'],
            'hasAvatar' => !empty($r['avatar']),
            'avatarAt'  => (string)($r['avatarAt'] ?? ''),
            'status'    => $st,
            'reason'    => ($adm || $mine) ? (string)($r['reason'] ?? '') : '',
            'at'        => (string)($r['at'] ?? ''),
            'version'   => (int)($r['version'] ?? 1),
        ];
    }

    /* 已排除（无需提交）名单：uid => 原因；并区分「主办方手动标记」与「数据自动判定」 */
    $exMap = []; $exManual = [];
    foreach ((array)$gate['excluded'] as $x) {
        $exMap[(int)$x['uid']] = (string)$x['reason'];
        if (!empty($x['byManual'])) $exManual[(int)$x['uid']] = true;
    }
    /* 主办方强制「必须提交」名单 */
    $forceMap = [];
    foreach ((array)($gate['forced'] ?? []) as $u) $forceMap[(int)$u] = true;

    /* 名单盘面：八强 / 擂主 各自是否已交（未解锁时只给「是否已交」的进度，不给牌表内容） */
    $roster = [];
    foreach ($role as $u => $r) {
        $i = deck_find($d, $u);
        $rec = $i >= 0 ? $d['list'][$i] : null;
        $mineRow = ((int)$u === (int)$myUid);
        $rShow   = $adm || $mineRow || ($canPublic && $rec && ($rec['status'] ?? '') === 'approved');
        $tx      = deck_text_of($u, $players, $rec);     // 最佳成绩 / 比赛宣言（来自选手卡）
        $roster[] = [
            'uid'       => (int)$u,
            'nick'      => isset($umap[$u]) ? display_name($umap[$u]) : ('选手#' . $u),
            'role'      => $r,
            'mine'      => $mineRow,
            'status'    => $rec ? (string)($rec['status'] ?? 'pending') : 'none',
            'hasAvatar' => $rec ? !empty($rec['avatar']) : false,
            'avatarAt'  => $rec ? (string)($rec['avatarAt'] ?? '') : '',
            'note'      => $rShow && $rec ? (string)($rec['note'] ?? '') : '',
            /* 展示信息（最佳成绩 / 比赛宣言）：主办方要看得到才能审，含来源与审核状态 */
            'best'      => $rShow ? $tx['best'] : '',
            'motto'     => $rShow ? $tx['motto'] : '',
            'textStatus' => $tx['status'],
            'textFrom'   => $tx['from'],
            'at'        => $rec ? (string)($rec['at'] ?? '') : '',
            'reason'    => ($adm || $mineRow) && $rec ? (string)($rec['reason'] ?? '') : '',
            'excluded'  => isset($exMap[(int)$u]),
            'excludedReason' => isset($exMap[(int)$u]) ? $exMap[(int)$u] : '',
            'excludedByManual' => isset($exManual[(int)$u]),   // true = 主办方手动标记的「无需提交」
            'forced'    => isset($forceMap[(int)$u]),          // true = 主办方强制「必须提交」
            'decks'     => $rShow ? array_values((array)($rec['decks'] ?? [])) : [],
            'deckCnt'   => $rec ? count((array)($rec['decks'] ?? [])) : 0,
        ];
    }
    usort($roster, function ($a, $b) {
        if ($a['role'] !== $b['role']) return ($a['role'] === 'defender') ? -1 : 1;
        return $a['uid'] - $b['uid'];
    });

    $my = null;
    if ($myUid > 0 && isset($role[(int)$myUid])) {
        $i = deck_find($d, (int)$myUid);
        $rec = $i >= 0 ? $d['list'][$i] : null;
        $txMy = deck_text_of((int)$myUid, $players, $rec);   // 我自己的展示文字（表单回填用）
        $my = [
            'uid'     => (int)$myUid,
            'role'    => $role[(int)$myUid],
            'decks'   => $rec ? array_values((array)($rec['decks'] ?? [])) : [],
            'note'    => $rec ? (string)($rec['note'] ?? '') : '',
            /* 展示信息：回填到「提交牌表」表单 —— 与「选手卡」同源（改一处两处同步） */
            'best'    => $txMy['best'],
            'motto'   => $txMy['motto'],
            'textStatus' => $txMy['status'],
            'textFrom'   => $txMy['from'],
            'hasAvatar' => $rec ? !empty($rec['avatar']) : false,
            'avatarAt'  => $rec ? (string)($rec['avatarAt'] ?? '') : '',
            'status'  => $rec ? (string)($rec['status'] ?? 'pending') : 'none',
            'reason'  => $rec ? (string)($rec['reason'] ?? '') : '',
            'at'      => $rec ? (string)($rec['at'] ?? '') : '',
            'version' => $rec ? (int)($rec['version'] ?? 1) : 0,
            /* 修改记录（不含图片，仅留痕）：解锁后重新提交不会重新锁定，但会追加一条 */
            'history' => $rec ? array_values((array)($rec['history'] ?? [])) : [],
            'excluded' => isset($exMap[(int)$myUid]),
            'excludedReason' => isset($exMap[(int)$myUid]) ? $exMap[(int)$myUid] : '',
        ];
    }

    return [
        'cfg'      => $cfg,
        'open'     => $open,
        'admin'    => $adm,
        'top8'     => array_map('intval', $top8),
        /* 本场交牌表的「提交阶段」：size（人数）+ stageName（八强 / 四强 …），前端与机器人据此显示文案 */
        'stageSize' => (int)($cfg['size'] ?? 8),
        'stageName' => deck_stage_name((int)($cfg['size'] ?? 8)),
        'defender' => $def,
        'final'    => $fin,
        'roster'   => $roster,
        'list'     => $subs,
        'my'       => $my,
        /* 【统一解锁状态】前端据此显示「八强牌表将在全部提交后公开（已提交 X / Y）」；
           八强选手卡（state.cardsGate）用的是同一份数据，两边不会出现不一致 */
        'gate'     => $gate,
        'unlocked' => $canPublic,
        'submittedCount' => (int)$gate['submittedCount'],
        'requiredCount'  => (int)$gate['requiredCount'],
        'mySubmitted'    => (bool)$gate['mySubmitted'],
        /* 兼容后台旧字段（done/total/pending/rejected 之前后端没给，后台一直显示 0） */
        'stats'    => [
            'need'      => (int)$gate['requiredCount'],
            'total'     => (int)$gate['requiredCount'],
            'submitted' => (int)$gate['submittedCount'],
            'done'      => (int)$gate['submittedCount'],
            'approved'  => (int)$gate['approvedCount'],
            'pending'   => (int)$gate['pendingCount'],
            'rejected'  => (int)$gate['rejectedCount'],
            'excluded'  => count((array)$gate['excluded']),
            'roster'    => count($role),
        ],
    ];
}

/* ---------- 八强 / 牌表 / 擂主 / 擂台赛：公开数据 ---------- */
if ($action === 'deck_view' && $method === 'GET') {
    $ev = load_event(); $players = load_players(); $m = load_matches();
    $umap = users_map(load_users());
    ok(['deck' => deck_view_all($ev, $players, $m, $umap, (int)logged_uid())]);
}

/* ---------- 卡组截图（与牌表共用统一解锁状态：未解锁时仅管理员与本人可见，直接拿 URL 也拿不到） ---------- */
if ($action === 'deck_shot' && $method === 'GET') {
    $ev = load_event(); $players = load_players(); $m = load_matches();
    $uid = (int)($_GET['uid'] ?? 0);
    $idx = (int)($_GET['i'] ?? -1);
    if ($uid <= 0) err('缺少选手', 400);
    $d = load_decks();
    $i = deck_find($d, $uid);
    if ($i < 0) err('该选手尚未提交牌表', 404);
    $rec  = $d['list'][$i];
    $gate = deck_gate($ev, $m, $players, (int)logged_uid(), $d);
    $mine = ($uid === (int)logged_uid());
    if (!is_admin() && !$mine && !($gate['unlocked'] && ($rec['status'] ?? '') === 'approved')) {
        err(deck_stage_name((int)(deck_cfg($ev)['size'] ?? 8)) . '牌表将在全部选手提交后公开', 403);
    }
    $decks = array_values((array)($rec['decks'] ?? []));
    if ($idx < 0 || !isset($decks[$idx])) err('该套卡组不存在', 404);
    $f = basename((string)($decks[$idx]['shot'] ?? ''));
    if ($f === '') err('该套卡组未上传截图', 404);
    $ext = strtolower(pathinfo($f, PATHINFO_EXTENSION));
    if (!in_array($ext, ['png', 'jpeg', 'jpg', 'webp'], true)) err('图片格式不支持', 400);
    serve_media_file($GLOBALS['upDir'] . '/' . $f, $ext);
}

/* ---------- 个人照片（与牌表共用统一解锁状态：未解锁时仅管理员与本人可见） ---------- */
if ($action === 'deck_avatar' && $method === 'GET') {
    $ev = load_event(); $players = load_players(); $m = load_matches();
    $uid = (int)($_GET['uid'] ?? 0);
    if ($uid <= 0) err('缺少选手', 400);
    $d = load_decks();
    $i = deck_find($d, $uid);
    if ($i < 0) err('尚未提交照片', 404);
    $rec  = $d['list'][$i];
    $gate = deck_gate($ev, $m, $players, (int)logged_uid(), $d);
    $mine = ($uid === (int)logged_uid());
    if (!is_admin() && !$mine && !($gate['unlocked'] && ($rec['status'] ?? '') === 'approved')) {
        err('该照片将在' . deck_stage_name((int)(deck_cfg($ev)['size'] ?? 8)) . '全部提交后公开', 403);
    }
    if (empty($rec['avatar'])) err('尚未提交照片', 404);
    $f = basename((string)$rec['avatar']);
    $ext = strtolower(pathinfo($f, PATHINFO_EXTENSION));
    if (!in_array($ext, ['png', 'jpeg', 'jpg', 'webp'], true)) err('图片格式不支持', 400);
    serve_media_file($GLOBALS['upDir'] . '/' . $f, $ext);
}

/* ---------- 交牌表：单张图片上传（逐张上传，绕开服务器对单请求体积的限制）----------
 * 为什么需要它：宝塔 WAF 对「单个请求体」有上限（本站线上实测约 640KB，超过就返回一页
 * HTML 拦截页「Nginx缓冲区溢出」，前端解析 JSON 失败 → 表现为「403 提交失败」）。
 * 而「4 套卡组截图 + 1 张照片」的 base64 塞进一个请求通常有 1~3MB，必然被拦。
 * 因此图片改为「一张一个请求」先传、拿回文件名，最后再用 deck_submit 提交轻量 JSON。
 *
 * 权限：与 deck_submit 完全一致（已登录 + 八强选手/空降擂主 + 交牌已开放）。
 * 归属：文件名前缀固定为 dk{uid}_{第几套}_ / av{uid}_，deck_submit 只接受本人前缀的文件，
 *       所以无法靠传文件名去引用别人的图片。
 * 参数：{ kind: 'deck'|'avatar', idx: 第几套(0 起), data: dataURL }
 * 返回：{ ok:true, file:'xxx.jpg' }（文件在该赛事的 uploads/ 目录） */
if ($action === 'deck_img' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $cfg  = deck_cfg($ev);
    $top8 = deck_stage_uids($ev, $m);
    $def  = defender_of($ev);
    $isPlayer = in_array((int)$uid, $top8, true);
    $isDef    = ($def['uid'] > 0 && (int)$uid === $def['uid']);
    if (!$isPlayer && !$isDef) err('本提交仅对' . deck_stage_name((int)$cfg['size']) . '（及以上阶段）选手与空降擂主开放');
    if (!deck_is_open($cfg, $top8)) err('本场交牌表尚未开放');

    if ((string)($body['kind'] ?? '') === 'avatar') {
        $prefix = 'av' . (int)$uid . '_';
    } else {
        $idx = (int)($body['idx'] ?? 0);
        if ($idx < 0 || $idx > 10) err('卡组序号不合法');
        $prefix = 'dk' . (int)$uid . '_' . ($idx + 1) . '_';
    }

    $fn = save_data_img((string)($body['data'] ?? ''), $GLOBALS['upDir'], $prefix);
    if ($fn === null) err('图片无效或超过 2.5MB，请换一张（支持 jpg / png / webp）');

    deck_files_drop($prefix, $fn);      // 同槽位重复上传只留最新一张，避免堆垃圾文件
    ok(['file' => $fn]);
}

/* ---------- 提交牌表 + 个人照片（八强选手 / 空降擂主本人） ---------- */
if ($action === 'deck_submit' && $method === 'POST') {
    $uid = need_login();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $ev = load_event(); $players = load_players(); $m = load_matches();
    $cfg  = deck_cfg($ev);
    $top8 = deck_stage_uids($ev, $m);
    $def  = defender_of($ev);

    $isPlayer = in_array((int)$uid, $top8, true);
    $isDef    = ($def['uid'] > 0 && (int)$uid === $def['uid']);
    if (!$isPlayer && !$isDef) err('本提交仅对' . deck_stage_name((int)$cfg['size']) . '（及以上阶段）选手与空降擂主开放');
    if (!deck_is_open($cfg, $top8)) err('本场交牌表尚未开放');

    $d = load_decks();
    $i = deck_find($d, $uid);
    $rec = ($i >= 0) ? $d['list'][$i] : ['uid' => (int)$uid, 'avatar' => '', 'avatarAt' => ''];

    /* 牌表：职业 × 套数（每套含卡组代码 + 卡组截图；去空、职业去重并校验白名单） */
    $classes = hs_classes();
    $decks = [];
    $oldDecks = (array)($rec['decks'] ?? []);
    $idx = 0;
    foreach ((array)($body['decks'] ?? []) as $x) {
        $cls = clean_str(is_array($x) ? ($x['cls'] ?? '') : $x, 12);
        if ($cls === '') continue;
        if (!in_array($cls, $classes, true)) err('职业不在可选范围内：' . $cls);

        $old = isset($oldDecks[$idx]) ? $oldDecks[$idx] : [];
        $one = ['cls' => $cls];

        /* 卡组代码：开启「必填卡组代码」后每套都要粘贴套牌码，关闭时为选填。
           留空则沿用「同职业」的旧代码（换职业不继承），避免选手只改截图时把代码弄丢。 */
        $oldCls  = (string)(is_array($old) ? ($old['cls'] ?? '') : '');
        $oldCode = (string)(is_array($old) ? ($old['code'] ?? '') : '');
        $code = is_array($x) ? clean_str($x['code'] ?? '', 800) : '';
        if ($code === '' && $oldCls === $cls) $code = $oldCode;
        if ($code === '' && !empty($cfg['requireCode'])) {
            err('请填写第 ' . ($idx + 1) . ' 套（' . $cls . '）的卡组代码');
        }
        $one['code'] = $code;

        /* 卡组截图：优先用「逐张上传」(deck_img) 返回的文件名 —— 一次请求只带一张图，
           不会被 WAF 的请求体上限拦掉；同时兼容一次性 base64 提交；都没有则沿用上次的图。 */
        $shot = is_array($old) ? (string)($old['shot'] ?? '') : '';
        $want = 'dk' . (int)$uid . '_' . ($idx + 1) . '_';
        if (is_array($x) && !empty($x['shotFile'])) {
            $f = basename(clean_str($x['shotFile'], 80));
            if (strpos($f, $want) !== 0 || !is_file($GLOBALS['upDir'] . '/' . $f)) {
                err('第 ' . ($idx + 1) . ' 套截图上传已失效，请重新选择图片后提交');
            }
            if ($shot !== '' && $shot !== $f && is_file($GLOBALS['upDir'] . '/' . $shot)) @unlink($GLOBALS['upDir'] . '/' . $shot);
            deck_files_drop($want, $f);
            $shot = $f;
        } elseif (is_array($x) && !empty($x['shotData'])) {
            $fn = save_data_img($x['shotData'], $GLOBALS['upDir'], $want);
            if ($fn === null) err('第 ' . ($idx + 1) . ' 套卡组截图无效或超过 2.5MB，请换一张（支持 jpg / png / webp）');
            if ($shot !== '' && is_file($GLOBALS['upDir'] . '/' . $shot)) @unlink($GLOBALS['upDir'] . '/' . $shot);
            $shot = $fn;
        }
        $one['shot'] = $shot;
        if ($cfg['requireShot'] && $shot === '') {
            err('请上传第 ' . ($idx + 1) . ' 套（' . $cls . '）的卡组截图');
        }

        $decks[] = $one;
        $idx++;
    }
    $seen = [];
    foreach ($decks as $k => $x) {
        if (isset($seen[$x['cls']])) err('职业不能重复：' . $x['cls']);
        $seen[$x['cls']] = true;
    }
    $need = (int)$cfg['count'];
    if (count($decks) !== $need) err('请提交 ' . $need . ' 套卡组（当前 ' . count($decks) . ' 套）');
    $rec['decks'] = array_values($decks);
    $rec['note']  = clean_str($body['note'] ?? '', 300);

    /* 展示信息：最佳成绩 / 比赛宣言 —— 就存在这条交牌表记录里，随牌表一起审核、一起公示。
       （「选手卡」功能已下线，只保留八强交牌表这一条链路）
       ⚠ 只有请求里带了 best / motto 键才更新：旧版前端（浏览器缓存）提交时不带这两个键，
         不能因为这样就把他已经填好的内容清空。 */
    if (array_key_exists('best', $body) || array_key_exists('motto', $body)) {
        if (array_key_exists('best', $body))  $rec['best']  = clean_str($body['best'] ?? '', 60);
        if (array_key_exists('motto', $body)) $rec['motto'] = clean_str($body['motto'] ?? '', 60);
    }

    /* 个人照片：必须上传（首次）；后续可只改牌表。
       同样优先取「逐张上传」(deck_img) 的文件名，兼容一次性 base64 上传。 */
    if (!empty($body['avatarData'])) {
        $fn = save_data_img($body['avatarData'], $GLOBALS['upDir'], 'av' . (int)$uid . '_');
        if ($fn === null) err('照片无效或超过 2.5MB，请换一张（支持 jpg / png / webp）');
        if (!empty($rec['avatar']) && is_file($GLOBALS['upDir'] . '/' . $rec['avatar'])) @unlink($GLOBALS['upDir'] . '/' . $rec['avatar']);
        $rec['avatar'] = $fn;
        $rec['avatarAt'] = now_str();
    } elseif (!empty($body['avatarFile'])) {
        $f = basename(clean_str($body['avatarFile'], 80));
        if (strpos($f, 'av' . (int)$uid . '_') !== 0 || !is_file($GLOBALS['upDir'] . '/' . $f)) {
            err('照片上传已失效，请重新选择图片后提交');
        }
        if (!empty($rec['avatar']) && $rec['avatar'] !== $f && is_file($GLOBALS['upDir'] . '/' . $rec['avatar'])) @unlink($GLOBALS['upDir'] . '/' . $rec['avatar']);
        deck_files_drop('av' . (int)$uid . '_', $f);
        $rec['avatar'] = $f;
        $rec['avatarAt'] = now_str();
    }
    if ($cfg['requireAvatar'] && empty($rec['avatar'])) err('请先上传个人照片（' . deck_stage_name((int)$cfg['size']) . '风采展示用）');

    /* 版本 + 修改记录：解锁后重新提交【不会】重新锁定（已交人数按「有无记录」统计，重交只更新同一条），
       但会追加一条历史留痕（只记版本 / 时间 / 职业与备注，不存图片，避免数据膨胀）。 */
    $rec['version']   = (int)($rec['version'] ?? 0) + 1;
    $rec['history']   = array_slice(array_merge(
        (array)($rec['history'] ?? []),
        [[
            'version' => (int)$rec['version'],
            'at'      => now_str(),
            'classes' => array_values(array_map(function ($x) { return (string)($x['cls'] ?? ''); }, (array)$rec['decks'])),
            'note'    => (string)$rec['note'],
        ]]
    ), -5);
    $rec['role']      = $isDef ? 'defender' : 'player';
    $rec['status']    = 'pending';
    $rec['reason']    = '';
    $rec['at']        = now_str();
    $rec['decidedAt'] = '';

    /* 锁内「读 → 改 → 写」：多人同时提交不会互相覆盖，保证已交人数与解锁状态判定准确 */
    $saved = deck_file_update(function ($dd) use ($rec) {
        $k = deck_find($dd, (int)$rec['uid']);
        if ($k >= 0) {
            $cur = $dd['list'][$k];
            /* 并发情况下别把对方刚上传的照片覆盖掉 */
            if (empty($rec['avatar']) && !empty($cur['avatar'])) {
                $rec['avatar']   = $cur['avatar'];
                $rec['avatarAt'] = (string)($cur['avatarAt'] ?? '');
            }
            $dd['list'][$k] = $rec;
        } else {
            $dd['seq'] = (int)$dd['seq'] + 1;
            $rec['id'] = (int)$dd['seq'];
            $dd['list'][] = $rec;
        }
        return $dd;
    });
    if (!is_array($saved)) err('保存失败，请检查赛事数据目录写权限', 500);

    $umap = users_map(load_users());
    ok(['message' => '已提交，等待主办方审核', 'deck' => deck_view_all($ev, $players, $m, $umap, $uid)]);
}

/* ---------- 主办方：保存交牌表 / 八强配置 + 空降擂主 ---------- */
if ($action === 'admin_deck_cfg' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $ev = load_event();
    $c  = deck_cfg($ev);
    if (array_key_exists('enabled', $body))       $c['enabled'] = !empty($body['enabled']);
    if (array_key_exists('openMode', $body))      $c['openMode'] = ($body['openMode'] === 'manual') ? 'manual' : 'auto';
    if (array_key_exists('openManual', $body))    $c['openManual'] = !empty($body['openManual']);
    if (array_key_exists('requireAvatar', $body)) $c['requireAvatar'] = !empty($body['requireAvatar']);
    if (array_key_exists('requireCode', $body))   $c['requireCode'] = !empty($body['requireCode']);
    if (array_key_exists('requireShot', $body))   $c['requireShot'] = !empty($body['requireShot']);
    if (array_key_exists('publicDecks', $body))   $c['publicDecks'] = !empty($body['publicDecks']);
    if (array_key_exists('count', $body))         $c['count'] = max(1, min(11, (int)$body['count']));
    if (array_key_exists('size', $body)) {
        $sz = (int)$body['size'];
        $c['size'] = in_array($sz, [2, 4, 8, 16], true) ? $sz : 8;   // 提交阶段人数：八强 8 / 四强 4 / 决赛 2 / 十六强 16
    }
    unset($c['classes']);       // 与赛事「职业清单」无关，别写进 event.json
    unset($c['enforce']);       // 旧字段清理：「未交牌处理」已下线 —— 交牌表模式下未交牌的人连 Ban 都提交不了，
                                // 自然也无法上报比分，这个开关从来没有生效过，删掉以免误导
    $ev['deck'] = $c;

    /* 空降擂主：站内账号（从报名名单里选；清空则取消） */
    if (array_key_exists('defenderUid', $body)) {
        $du = (int)$body['defenderUid'];
        $ev['defender'] = [
            'uid'   => $du > 0 ? $du : 0,
            'title' => clean_str($body['defenderTitle'] ?? '空降擂主', 20) ?: '空降擂主',
            'note'  => clean_str($body['defenderNote'] ?? '', 120),
        ];
    }
    if (!save_event($ev)) err('保存失败，请检查赛事数据目录写权限', 500);

    $players = load_players(); $m = load_matches();
    $umap = users_map(load_users());
    ok(['message' => '交牌表设置已保存', 'deck' => deck_view_all($ev, $players, $m, $umap, (int)logged_uid())]);
}

/* ---------- 主办方：八强交牌表门禁（强制解锁 / 标记无需提交） ----------
 * 解锁状态统一由 deck_gate() 计算：submittedCount >= requiredCount，或主办方强制解锁。
 * 有人弃权 / 退赛 / 轮空不交牌时，用它把该选手标为「无需提交」，避免永远卡在未解锁（避免死锁）。 */
if ($action === 'admin_deck_gate' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $ev = load_event();
    $c  = deck_cfg($ev);
    unset($c['classes']);
    $msg = '已更新交牌表解锁设置';

    if (array_key_exists('forceOpen', $body)) $c['forceOpen'] = !empty($body['forceOpen']);

    if (array_key_exists('uid', $body)) {
        $u = (int)$body['uid'];
        if ($u > 0) {
            $w = array_values(array_unique(array_map('intval', (array)($c['waived'] ?? []))));
            $f = array_values(array_unique(array_map('intval', (array)($c['force'] ?? []))));
            /* mode：auto  = 取消手工标记（回到按报名数据自动判定）
                     waive = 标记「无需提交」；force = 强制「必须提交」（没报名本场也计入必交人数）
               兼容旧调用：只传 waive=0/1 */
            $mode = (string)($body['mode'] ?? '');
            if (!in_array($mode, ['auto', 'waive', 'force'], true)) {
                $mode = !empty($body['waive']) ? 'waive' : 'auto';
            }
            $w = array_values(array_diff($w, [$u]));
            $f = array_values(array_diff($f, [$u]));
            if ($mode === 'waive') {
                $w[] = $u;
                $msg = '已标记该选手无需提交（不计入必交人数）';
            } elseif ($mode === 'force') {
                $f[] = $u;
                $msg = '已列为「必须提交」：他会计入必交人数，全部交齐后才会自动公开';
            } else {
                $msg = '已取消手工标记，按报名数据自动判定';
            }
            $c['waived'] = $w;
            $c['force']  = $f;
        }
    }
    $ev['deck'] = $c;
    if (!save_event($ev)) err('保存失败，请检查赛事数据目录写权限', 500);
    audit_log('deck_gate', (int)($body['uid'] ?? 0),
        '强制解锁=' . (!empty($c['forceOpen']) ? '1' : '0') . ' 无需提交=' . implode(',', (array)$c['waived'])
        . ' 强制需提交=' . implode(',', (array)($c['force'] ?? [])));

    $players = load_players(); $m = load_matches();
    $umap = users_map(load_users());
    ok(['message' => $msg, 'deck' => deck_view_all($ev, $players, $m, $umap, (int)logged_uid())]);
}

/* ---------- 主办方：审核牌表（单人 / 批量通过） ---------- */
if ($action === 'admin_deck_decide' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $act = (string)($body['act'] ?? '');
    if (!in_array($act, ['approve', 'reject', 'del'], true)) err('非法操作');
    $d = load_decks();
    $targets = [];
    if (!empty($body['all']) && $act !== 'del') {
        foreach ($d['list'] as $i => $r) { if (($r['status'] ?? '') === 'pending') $targets[] = $i; }
        if (!$targets) err('没有待审核的提交');
    } else {
        $i = deck_find($d, (int)($body['uid'] ?? 0));
        if ($i < 0) err('该选手还没有提交');
        $targets[] = $i;
    }

    /* 删除提交：把记录连同它的照片一起删掉（测试提交 / 交错了人时用）
       —— 顺带清掉该账号在 uploads/ 里的残留上传（逐张上传未提交成功的临时图） */
    if ($act === 'del') {
        $uids = [];
        foreach ($targets as $i) {
            $r   = $d['list'][$i];
            $uid = (int)$r['uid'];
            $files = [];
            foreach ((array)($r['decks'] ?? []) as $x) {
                if (!empty($x['shot'])) $files[] = basename((string)$x['shot']);
            }
            if (!empty($r['avatar'])) $files[] = basename((string)$r['avatar']);
            foreach ($files as $f) {
                if ($f !== '' && is_file($GLOBALS['upDir'] . '/' . $f)) @unlink($GLOBALS['upDir'] . '/' . $f);
            }
            deck_files_drop('dk' . $uid . '_', '');       // 截图（含未提交成功的临时图）
            deck_files_drop('av' . $uid . '_', '');       // 个人风采照片（同上）
            $uids[] = $uid;
        }
        $d['list'] = array_values(array_filter($d['list'], function ($r) use ($uids) {
            return !in_array((int)$r['uid'], $uids, true);
        }));
        if (!save_decks($d)) err('保存失败，请检查赛事数据目录写权限', 500);

        $ev = load_event(); $players = load_players(); $m = load_matches();
        $users = load_users();
        $names = [];
        foreach ($uids as $u) {
            $u2 = find_user_by_id($users, $u);
            $names[] = $u2 ? display_name($u2) : ('#' . $u);
        }
        audit_log('deck_del', 0, '删除交牌表提交（uid ' . implode(',', $uids) . '）');
        ok([
            'message' => '已删除 ' . count($uids) . ' 份提交（含截图与照片）：' . implode('、', $names),
            'deck' => deck_view_all($ev, $players, $m, users_map($users), (int)logged_uid()),
        ]);
    }
    $reason = clean_str($body['reason'] ?? '', 100);
    foreach ($targets as $i) {
        $d['list'][$i]['status']    = ($act === 'approve') ? 'approved' : 'rejected';
        $d['list'][$i]['reason']    = ($act === 'approve') ? '' : ($reason ?: '未通过审核，请修改后重新提交');
        $d['list'][$i]['decidedAt'] = now_str();
    }
    if (!save_decks($d)) err('保存失败，请检查赛事数据目录写权限', 500);

    $ev = load_event(); $players = load_players(); $m = load_matches();
    $umap = users_map(load_users());
    ok([
        'message' => ($act === 'approve' ? '已通过 ' : '已驳回 ') . count($targets) . ' 份提交',
        'deck' => deck_view_all($ev, $players, $m, $umap, (int)logged_uid()),
    ]);
}

/* ---------- 主办方：创建 / 录入冠军挑战赛（擂主 vs 分组冠军） ---------- */
if ($action === 'admin_final_save' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $ev  = load_event();
    $def = defender_of($ev);
    $fin = final_of($ev);

    if (array_key_exists('aUid', $body))     $fin['aUid'] = (int)$body['aUid'];
    if (array_key_exists('bUid', $body))     $fin['bUid'] = (int)$body['bUid'];
    if (array_key_exists('bestOf', $body))   $fin['bestOf'] = max(1, min(9, (int)$body['bestOf']));
    if (array_key_exists('banCount', $body)) $fin['banCount'] = max(0, min(3, (int)$body['banCount']));
    if (array_key_exists('bansA', $body))    $fin['bansA'] = array_values(array_filter(array_map(function ($v) { return clean_str($v, 12); }, (array)$body['bansA'])));
    if (array_key_exists('bansB', $body))    $fin['bansB'] = array_values(array_filter(array_map(function ($v) { return clean_str($v, 12); }, (array)$body['bansB'])));
    if (array_key_exists('note', $body))     $fin['note'] = clean_str($body['note'] ?? '', 200);
    if (array_key_exists('active', $body))   $fin['active'] = !empty($body['active']);
    if (!$fin['aUid'] && $def['uid']) $fin['aUid'] = (int)$def['uid'];
    if (!$fin['aUid'] || !$fin['bUid']) err('请先设置空降擂主，并确认分组冠军已产生');

    /* 比分与胜者：主办方直接判定 */
    $decided = array_key_exists('scoreA', $body) && array_key_exists('scoreB', $body) && $body['scoreA'] !== '' && $body['scoreB'] !== '';
    if ($decided) {
        $sa = max(0, (int)$body['scoreA']); $sb = max(0, (int)$body['scoreB']);
        if ($sa === $sb) err('擂台赛不允许平局，请填写最终比分');
        $fin['scoreA'] = $sa; $fin['scoreB'] = $sb;
        $fin['winner'] = ($sa > $sb) ? $fin['aUid'] : $fin['bUid'];
        $fin['decidedAt'] = now_str();
        $fin['active'] = true;
        /* 真冠军以擂台赛胜者为准；原始分组冠军留档 */
        if (empty($ev['bracketChampion']) && !empty($ev['champion'])) $ev['bracketChampion'] = $ev['champion'];
        $ev['champion'] = $fin['winner'];
    }
    $ev['final'] = $fin;
    if (!save_event($ev)) err('保存失败，请检查赛事数据目录写权限', 500);

    $players = load_players(); $m = load_matches();
    $umap = users_map(load_users());
    ok([
        'message' => $decided ? '擂台赛结果已记录，最终冠军已更新' : '擂台赛已创建',
        'deck' => deck_view_all($ev, $players, $m, $umap, (int)logged_uid()),
    ]);
}

/* ---------- 主办方：撤销冠军挑战赛（恢复分组冠军） ---------- */
if ($action === 'admin_final_clear' && $method === 'POST') {
    need_admin();
    $ev = load_event();
    if (!empty($ev['bracketChampion'])) { $ev['champion'] = (int)$ev['bracketChampion']; }
    $ev['final'] = [
        'active' => false, 'aUid' => 0, 'bUid' => 0, 'bestOf' => 5, 'banCount' => 1,
        'bansA' => [], 'bansB' => [], 'scoreA' => null, 'scoreB' => null,
        'winner' => 0, 'note' => '', 'decidedAt' => '',
    ];
    if (!save_event($ev)) err('保存失败，请检查赛事数据目录写权限', 500);
    $players = load_players(); $m = load_matches();
    $umap = users_map(load_users());
    ok(['message' => '已撤销擂台赛，冠军恢复为分组冠军', 'deck' => deck_view_all($ev, $players, $m, $umap, (int)logged_uid())]);
}

/* ================= 冠军竞猜（赛事级） =================
 * 存储：data/events/{slug}/guess.json
 *  · 一人一票：按「战网ID」去重 —— 同一战网ID 即使有多个账号也只有一票
 *  · 截止前可以改票（记改票次数）；截止后 / 结算后对外公开明细与统计
 *  · 候选默认取「八强那一轮」的参赛选手，后台也可以手动指定
 */
function guess_file() { return $GLOBALS['tDir'] . '/guess.json'; }

function guess_default() {
    return [
        'enabled'    => false,
        'title'      => '冠军竞猜',
        'note'       => '',
        'deadline'   => '',
        'prize'      => '神秘奖品',
        'rule'       => 'draw',        // draw = 猜中的人里抽 1 人 | split = 猜中的人平分
        'voters'     => 'players',     // players = 仅本赛事报名通过的选手 | all = 所有登录用户
        'reveal'     => true,          // 截止后是否公开「谁猜了谁」
        'contenders' => [],            // 手动指定候选 uid（空 = 自动取八强）
        'entries'    => [],            // uid => { uid, nick, bt, pickUid, pickName, at, upd }
        'result'     => null,          // { championUid, championName, settledAt, hits[], draw{} }
        'seq'        => 0,
    ];
}

function guess_read() {
    $raw = json_read(guess_file(), null);
    $d   = guess_default();
    if (is_array($raw)) {
        foreach ($raw as $k => $v) { if (array_key_exists($k, $d)) $d[$k] = $v; }
    }
    if (!is_array($d['entries']))    $d['entries']    = [];
    if (!is_array($d['contenders'])) $d['contenders'] = [];
    return $d;
}

function guess_write($d) {
    $dir = dirname(guess_file());
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    return json_write(guess_file(), $d);
}

/** 战网ID 归一化：大小写 / 空格 / 全角＃ 的不同写法算同一个人（一人一票的依据） */
function guess_bt_key($bt) {
    $s = trim((string)$bt);
    if ($s === '') return '';
    $s = str_replace('＃', '#', $s);
    $s = preg_replace('/\s+/u', '', $s);
    return mb_strtolower($s, 'UTF-8');
}

/** 是否已过截止时间（没填截止时间 = 不自动截止） */
function guess_closed($cfg) {
    $dl = trim((string)$cfg['deadline']);
    if ($dl === '') return false;
    $ts = strtotime($dl);
    return $ts !== false && time() >= $ts;
}

/** 竞猜候选：优先后台手动指定，否则取「八强那一轮」的参赛选手 */
function guess_contenders($cfg, $players, $m, $umap) {
    $ids = [];
    foreach ((array)$cfg['contenders'] as $u) { $u = (int)$u; if ($u > 0) $ids[$u] = true; }
    if (!$ids) {
        $rounds = (int)($m['meta']['rounds'] ?? 0);
        if ($rounds >= 3) {
            $round = $rounds - 2;                       // 八强 = 总轮数往前数第 3 轮
            foreach ((array)($m['list'] ?? []) as $x) {
                if ((int)($x['round'] ?? 0) !== $round) continue;
                foreach (['playerA', 'playerB'] as $k) {
                    $u = (int)($x[$k] ?? 0);
                    if ($u > 0) $ids[$u] = true;
                }
            }
        }
    }
    $pmap = [];
    foreach ((array)($players['list'] ?? []) as $p) { $pmap[(int)$p['uid']] = $p; }
    $out = [];
    foreach (array_keys($ids) as $uid) {
        $p = isset($pmap[$uid]) ? $pmap[$uid] : null;
        $u = isset($umap[$uid]) ? $umap[$uid] : null;
        /* 报名名单里只有战网ID、没有昵称字段，所以昵称要回退到账号昵称，
           再回退到战网ID（否则候选会显示成空白或「选手#uid」） */
        $nick = $p ? trim((string)($p['nick'] ?? '')) : '';
        if ($nick === '') $nick = $u ? trim((string)display_name($u)) : '';
        if ($nick === '') $nick = $p ? trim((string)($p['battletag'] ?? '')) : '';
        if ($nick === '') $nick = '选手#' . (int)$uid;
        $out[] = [
            'uid'       => (int)$uid,
            'nick'      => $nick,
            'battletag' => $p ? (string)($p['battletag'] ?? '') : '',
        ];
    }
    usort($out, function ($a, $b) { return $a['uid'] - $b['uid']; });
    return $out;
}

/** 参赛者显示名：优先本赛事名单里的昵称 */
function guess_nick_of($players, $umap, $uid) {
    $uid = (int)$uid;
    foreach ((array)($players['list'] ?? []) as $p) {
        if ((int)$p['uid'] === $uid) {
            $n = (string)($p['nick'] ?? '');
            if ($n !== '') return $n;
        }
    }
    $u = isset($umap[$uid]) ? $umap[$uid] : null;
    return $u ? display_name($u) : ('选手#' . $uid);
}

/** 参赛者战网ID：先查本赛事名单，再查账号资料 */
function guess_bt_of($players, $umap, $uid) {
    $uid = (int)$uid;
    foreach ((array)($players['list'] ?? []) as $p) {
        if ((int)$p['uid'] === $uid) {
            $b = (string)($p['battletag'] ?? '');
            if ($b !== '') return $b;
        }
    }
    $u = isset($umap[$uid]) ? $umap[$uid] : null;
    return $u ? (string)($u['bt'] ?? '') : '';
}

/** 投票资格：players = 必须是本赛事报名通过的选手；all = 任意登录用户 */
function guess_voter_ok($cfg, $players, $uid) {
    $uid = (int)$uid;
    if ($uid <= 0) return [false, '请先登录网站账号再参与竞猜'];
    if ((string)$cfg['voters'] !== 'players') return [true, ''];
    foreach ((array)($players['list'] ?? []) as $p) {
        if ((int)$p['uid'] === $uid) {
            $st = (string)($p['status'] ?? 'approved');
            if ($st === 'approved') return [true, ''];
            return [false, '你的报名还没通过审核，暂时不能参与竞猜'];
        }
    }
    return [false, '本赛事仅限已报名通过的选手参与竞猜（一个战网ID只有一票）'];
}

/**
 * 这张票是否已被别的账号占掉；返回占票的 uid（0 = 没被占）。
 * 身份锚点按「越强越好」匹配：战网ID > 绑定微信 > 账号本身。
 * 这样「所有人都能猜」时，换账号用同一个战网ID / 同一个微信也只能投一票。
 */
function guess_dup_uid($cfg, $btKey, $wx, $uid) {
    $btKey = (string)$btKey;
    $wx    = trim((string)$wx);
    foreach ((array)$cfg['entries'] as $e) {
        if ((int)($e['uid'] ?? 0) === (int)$uid) continue;
        if ($btKey !== '') {
            $ebt = guess_bt_key($e['bt'] ?? '');
            if ($ebt !== '' && $ebt === $btKey) return (int)($e['uid'] ?? 0);
        }
        if ($wx !== '') {
            $ewx = trim((string)($e['wx'] ?? ''));
            if ($ewx !== '' && $ewx === $wx) return (int)($e['uid'] ?? 0);
        }
    }
    return 0;
}

/** 取账号绑定的微信标识（登录绑过微信才有；用来做「一人一票」的第二个锚点） */
function guess_wx_of($umap, $uid) {
    $u = isset($umap[(int)$uid]) ? $umap[(int)$uid] : null;
    if (!$u) return '';
    foreach (['wxid', 'mpid'] as $k) {
        $v = trim((string)($u[$k] ?? ''));
        if ($v !== '') return $v;
    }
    return '';
}

/** 计票：pickUid => 票数（降序） */
function guess_tally($cfg) {
    $t = [];
    foreach ((array)$cfg['entries'] as $e) {
        $p = (int)($e['pickUid'] ?? 0);
        if ($p <= 0) continue;
        $t[$p] = (isset($t[$p]) ? $t[$p] : 0) + 1;
    }
    arsort($t);
    return $t;
}

/** 某选手的显示名（候选表里查不到就用 uid 兜底） */
function guess_name_of($contenders, $uid) {
    foreach ((array)$contenders as $c) {
        if ((int)$c['uid'] === (int)$uid) {
            $n = (string)$c['nick'];
            $b = (string)$c['battletag'];
            if ($n !== '' && $b !== '') {
                if ($b === $n || strpos($b, $n) === 0) return $b;   // 昵称就是战网ID前缀 → 只显示战网ID
                return $n . '（' . $b . '）';
            }
            return $n !== '' ? $n : ($b !== '' ? $b : ('选手#' . (int)$uid));
        }
    }
    return '选手#' . (int)$uid;
}

/** 公开视图：赛事页 / 小程序 / 机器人都用这一份 */
function guess_public_view($cfg, $players, $m, $umap, $uid) {
    $contenders = guess_contenders($cfg, $players, $m, $umap);
    $closed     = guess_closed($cfg) || is_array($cfg['result']);
    $view = [
        'enabled'    => !empty($cfg['enabled']),
        'title'      => (string)$cfg['title'],
        'note'       => (string)$cfg['note'],
        'deadline'   => (string)$cfg['deadline'],
        'prize'      => (string)$cfg['prize'],
        'rule'       => (string)$cfg['rule'],
        'voters'     => (string)$cfg['voters'],
        'closed'     => $closed,
        'contenders' => $contenders,
        'total'      => count((array)$cfg['entries']),
        'mine'       => null,
        'canVote'    => false,
        'voteWhy'    => '',
        'list'       => [],
        'hot'        => [],
        'result'     => null,
    ];

    $uid = (int)$uid;
    if ($uid > 0) {
        /* 现在我能不能投票（给前端做引导，省得点了才报错） */
        list($vOk, $vWhy) = guess_voter_ok($cfg, $players, $uid);
        if ($vOk) {
            $myBtKey = guess_bt_key(guess_bt_of($players, $umap, $uid));
            $myWx    = guess_wx_of($umap, $uid);
            if (guess_dup_uid($cfg, $myBtKey, $myWx, $uid) > 0) {
                $vOk = false;
                $vWhy = ($myBtKey !== '')
                    ? '这个战网ID已经用另一个账号投过票了（一个战网ID只有一票）'
                    : '这个微信号已经用另一个账号投过票了（一个微信号只有一票）';
            }
        }
        $view['canVote'] = $vOk;
        $view['voteWhy'] = $vWhy;

        foreach ((array)$cfg['entries'] as $e) {
            if ((int)($e['uid'] ?? 0) !== $uid) continue;
            $view['mine'] = [
                'pickUid'  => (int)($e['pickUid'] ?? 0),
                'pickName' => (string)($e['pickName'] ?? ''),
                'at'       => (string)($e['at'] ?? ''),
                'upd'      => (int)($e['upd'] ?? 0),
            ];
        }
    }

    /* 票数：实时公开 —— 谁领先一目了然，是参与感的主要来源（只给票数，不暴露谁投的） */
    $hot = [];
    foreach (guess_tally($cfg) as $pickUid => $n) {
        $hot[] = ['uid' => (int)$pickUid, 'name' => guess_name_of($contenders, $pickUid), 'votes' => (int)$n];
    }
    $view['hot'] = $hot;

    /* 「谁猜了谁」的明细：仍然只在截止（或结算）后才公开，避免跟风与针对性针对 */
    if ($closed && !empty($cfg['reveal'])) {
        $rows = [];
        foreach ((array)$cfg['entries'] as $e) {
            $rows[] = [
                'nick'     => (string)($e['nick'] ?? ''),
                'bt'       => (string)($e['bt'] ?? ''),
                'pickUid'  => (int)($e['pickUid'] ?? 0),
                'pickName' => (string)($e['pickName'] ?? ''),
                'at'       => (string)($e['at'] ?? ''),
                'upd'      => (int)($e['upd'] ?? 0),
            ];
        }
        usort($rows, function ($a, $b) { return strcmp($a['at'], $b['at']); });
        $view['list'] = $rows;
    }

    if (is_array($cfg['result'])) {
        $r = $cfg['result'];
        $champ = (int)($r['championUid'] ?? 0);
        $hitNames = [];
        foreach ((array)($r['hits'] ?? []) as $hu) {
            $hu = (int)$hu;
            $nick = '';
            foreach ((array)$cfg['entries'] as $e) {
                if ((int)($e['uid'] ?? 0) === $hu) { $nick = (string)($e['nick'] ?? ''); break; }
            }
            $hitNames[] = ['uid' => $hu, 'nick' => $nick !== '' ? $nick : ('选手#' . $hu)];
        }
        $view['result'] = [
            'championUid'  => $champ,
            'championName' => (string)($r['championName'] ?? guess_name_of($contenders, $champ)),
            'settledAt'    => (string)($r['settledAt'] ?? ''),
            'hits'         => array_map('intval', (array)($r['hits'] ?? [])),
            'hitNames'     => $hitNames,
            'draw'         => is_array($r['draw'] ?? null) ? $r['draw'] : null,
        ];
    }
    return $view;
}

/** 后台视图：含明细、计票、结算状态 */
function guess_admin_view($cfg, $players, $m, $umap) {
    $contenders = guess_contenders($cfg, $players, $m, $umap);
    $auto = [];
    if (!empty($cfg['contenders'])) {                    // 手动指定时，另外给出自动识别的八强供参考
        $tmp = $cfg; $tmp['contenders'] = [];
        $auto = guess_contenders($tmp, $players, $m, $umap);
    }
    $champUid = is_array($cfg['result']) ? (int)($cfg['result']['championUid'] ?? 0) : 0;
    $rows = [];
    foreach ((array)$cfg['entries'] as $e) {
        $rows[] = [
            'uid'      => (int)($e['uid'] ?? 0),
            'nick'     => (string)($e['nick'] ?? ''),
            'bt'       => (string)($e['bt'] ?? ''),
            'wx'       => (string)($e['wx'] ?? ''),
            'pickUid'  => (int)($e['pickUid'] ?? 0),
            'pickName' => (string)($e['pickName'] ?? ''),
            'at'       => (string)($e['at'] ?? ''),
            'upd'      => (int)($e['upd'] ?? 0),
            'hit'      => $champUid > 0 && (int)($e['pickUid'] ?? 0) === $champUid,
        ];
    }
    usort($rows, function ($a, $b) { return strcmp($b['at'], $a['at']); });
    $hot = [];
    foreach (guess_tally($cfg) as $pickUid => $n) {
        $hot[] = ['uid' => (int)$pickUid, 'name' => guess_name_of($contenders, $pickUid), 'votes' => (int)$n];
    }
    return [
        'enabled'      => !empty($cfg['enabled']),
        'title'        => (string)$cfg['title'],
        'note'         => (string)$cfg['note'],
        'deadline'     => (string)$cfg['deadline'],
        'prize'        => (string)$cfg['prize'],
        'rule'         => (string)$cfg['rule'],
        'voters'       => (string)$cfg['voters'],
        'reveal'       => !empty($cfg['reveal']),
        'contenders'   => $contenders,
        'autoContenders' => $auto,
        'closed'       => guess_closed($cfg),
        'total'        => count($rows),
        'rows'         => $rows,
        'hot'          => $hot,
        'result'       => is_array($cfg['result']) ? $cfg['result'] : null,
    ];
}

/* ---------- 竞猜状态（公开：赛事页 / 小程序 / 机器人） ---------- */
if ($action === 'guess_view' && $method === 'GET') {
    $players = load_players();
    $m       = load_matches();
    $umap    = users_map(load_users());
    $cfg     = guess_read();
    $uid     = (int)logged_uid();
    ok(['guess' => guess_public_view($cfg, $players, $m, $umap, $uid), 'uid' => $uid, 'login' => $uid > 0]);
}

/* ---------- 提交 / 修改竞猜 ----------
 *   本人：登录后提交，uid 取自 session
 *   主办方：可带 uid 代某个选手提交（供机器人 / 后台使用）
 */
if ($action === 'guess_submit' && $method === 'POST') {
    $body  = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $isAdm = is_admin();
    $uid   = (int)logged_uid();
    if ($isAdm && (int)($body['uid'] ?? 0) > 0) $uid = (int)$body['uid'];
    if ($uid <= 0) err('请先登录网站账号再参与竞猜', 401);

    $players = load_players();
    $m       = load_matches();
    $umap    = users_map(load_users());
    $cfg     = guess_read();
    if (empty($cfg['enabled'])) err('本赛事当前没有开启竞猜');
    if (is_array($cfg['result'])) err('竞猜已经结算，无法再提交');
    if (guess_closed($cfg)) err('竞猜已经截止，无法再提交或修改');

    list($vOk, $vWhy) = guess_voter_ok($cfg, $players, $uid);
    if (!$vOk) err($vWhy);

    $contenders = guess_contenders($cfg, $players, $m, $umap);
    if (!$contenders) err('八强名单还没产生，等对阵生成后再来猜');

    /* 解析选择：既支持候选 uid，也支持昵称 / 战网ID（含模糊） */
    $raw  = $body['pick'] ?? '';
    $pick = 0;
    if (is_numeric($raw)) {
        $pick = (int)$raw;
    } else {
        $needle = guess_bt_key($raw);
        if ($needle !== '') {
            $fuzzy = [];
            foreach ($contenders as $c) {
                $kn = guess_bt_key($c['nick']);
                $kb = guess_bt_key($c['battletag']);
                if ($kn === $needle || $kb === $needle) { $fuzzy[(int)$c['uid']] = true; continue; }
                foreach ([$kn, $kb] as $k) {
                    if ($k !== '' && (strpos($k, $needle) !== false || strpos($needle, $k) !== false)) {
                        $fuzzy[(int)$c['uid']] = true;
                    }
                }
            }
            if (count($fuzzy) === 1) { $keys = array_keys($fuzzy); $pick = (int)$keys[0]; }
            elseif (count($fuzzy) > 1) err('匹配到多位选手，请输入更完整的名字（可用战网ID）');
        }
    }
    $valid = false;
    foreach ($contenders as $c) { if ((int)$c['uid'] === $pick) $valid = true; }
    if (!$valid) err('请从八强名单里选择一位选手');

    /* 一人一票：身份锚点按「战网ID > 绑定微信 > 账号」依次判定 */
    $myBt  = guess_bt_of($players, $umap, $uid);
    $myWx  = guess_wx_of($umap, $uid);
    $btKey = guess_bt_key($myBt);
    if (guess_dup_uid($cfg, $btKey, $myWx, $uid) > 0) {
        err('你已经用另一个账号投过票了（同一个战网ID / 微信号只能投一票）；如需改动请用原账号，或联系主办方删除旧记录');
    }

    $entries = (array)$cfg['entries'];
    $key     = (string)$uid;
    $prev    = isset($entries[$key]) ? $entries[$key] : null;
    $entries[$key] = [
        'uid'      => $uid,
        'nick'     => guess_nick_of($players, $umap, $uid),
        'bt'       => $myBt,
        'wx'       => $myWx,
        'pickUid'  => $pick,
        'pickName' => guess_name_of($contenders, $pick),
        'at'       => $prev ? (string)($prev['at'] ?? now_str()) : now_str(),
        'upd'      => $prev ? (int)($prev['upd'] ?? 0) + 1 : 0,
    ];
    $cfg['entries'] = $entries;
    if (!guess_write($cfg)) err('保存失败，请检查赛事数据目录写权限', 500);

    ok([
        'message'  => $prev ? '已修改你的竞猜选择' : '竞猜提交成功',
        'changed'  => $prev ? 1 : 0,
        'pickName' => $entries[$key]['pickName'],
        'guess'    => guess_public_view($cfg, $players, $m, $umap, $uid),
    ]);
}

/* ---------- 竞猜后台状态（主办方） ---------- */
if ($action === 'guess_admin_state' && $method === 'GET') {
    need_admin();
    $players = load_players();
    $m       = load_matches();
    $umap    = users_map(load_users());
    ok(['guess' => guess_admin_view(guess_read(), $players, $m, $umap)]);
}

/* ---------- 保存竞猜配置（主办方） ---------- */
if ($action === 'guess_save' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $cfg  = guess_read();

    if (array_key_exists('enabled', $body))  $cfg['enabled']  = !empty($body['enabled']);
    if (array_key_exists('title', $body))    $cfg['title']    = clean_str($body['title'], 40);
    if (array_key_exists('note', $body))     $cfg['note']     = clean_str($body['note'], 300);
    if (array_key_exists('deadline', $body)) $cfg['deadline'] = clean_str($body['deadline'], 30);
    if (array_key_exists('prize', $body))    $cfg['prize']    = clean_str($body['prize'], 80);
    if (array_key_exists('rule', $body)) {
        $rule = (string)$body['rule'];
        $cfg['rule'] = ($rule === 'split') ? 'split' : 'draw';
    }
    if (array_key_exists('voters', $body)) {
        $v = (string)$body['voters'];
        $cfg['voters'] = ($v === 'all') ? 'all' : 'players';
    }
    if (array_key_exists('reveal', $body))   $cfg['reveal']   = !empty($body['reveal']);
    if (array_key_exists('contenders', $body)) {
        $list = [];
        foreach ((array)$body['contenders'] as $u) { $u = (int)$u; if ($u > 0) $list[$u] = true; }
        $cfg['contenders'] = array_keys($list);
    }
    if (empty($cfg['title'])) $cfg['title'] = '冠军竞猜';

    if (!guess_write($cfg)) err('保存失败，请检查赛事数据目录写权限', 500);
    $players = load_players();
    $m       = load_matches();
    $umap    = users_map(load_users());
    ok(['message' => '竞猜设置已保存', 'guess' => guess_admin_view($cfg, $players, $m, $umap)]);
}

/* ---------- 结算竞猜（主办方）：指定冠军，自动算出猜中的人 ---------- */
if ($action === 'guess_settle' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $cfg  = guess_read();
    $players = load_players();
    $m       = load_matches();
    $umap    = users_map(load_users());

    $champUid = (int)($body['championUid'] ?? 0);
    if ($champUid <= 0) {
        $ev = load_event();
        $champUid = (int)($ev['champion'] ?? 0);     // 没指定就用赛事已产生的冠军
    }
    if ($champUid <= 0) err('请选择冠军选手（或先在对阵表里产生冠军）');

    $contenders = guess_contenders($cfg, $players, $m, $umap);
    if (!$contenders) err('当前没有候选名单，无法结算');
    $inList = false;
    foreach ($contenders as $c) { if ((int)$c['uid'] === $champUid) $inList = true; }
    if (!$inList && empty($body['force'])) err('该选手不在候选名单里（确认要结算可再加 force 参数）');

    $hits = [];
    foreach ((array)$cfg['entries'] as $e) {
        if ((int)($e['pickUid'] ?? 0) === $champUid) $hits[] = (int)($e['uid'] ?? 0);
    }
    $cfg['result'] = [
        'championUid'  => $champUid,
        'championName' => guess_name_of($contenders, $champUid),
        'settledAt'    => now_str(),
        'hits'         => $hits,
        'draw'         => null,
    ];
    if (!guess_write($cfg)) err('保存失败，请检查赛事数据目录写权限', 500);
    ok([
        'message' => '竞猜已结算：猜中 ' . count($hits) . ' 人',
        'hitCount' => count($hits),
        'guess'   => guess_admin_view($cfg, $players, $m, $umap),
    ]);
}

/* ---------- 在猜中的人里抽 1 位（主办方）：记录随机种子，便于复核 ---------- */
if ($action === 'guess_draw' && $method === 'POST') {
    need_admin();
    $cfg = guess_read();
    if (!is_array($cfg['result'])) err('请先结算竞猜（选出冠军）再抽奖');
    $hits = array_values(array_map('intval', (array)($cfg['result']['hits'] ?? [])));
    if (!$hits) err('没有人猜中，无法抽奖（可考虑改为全员参与奖）');

    $seed = random_int(100000, 999999);
    $idx  = $seed % count($hits);
    $win  = (int)$hits[$idx];
    $nick = '';
    foreach ((array)$cfg['entries'] as $e) {
        if ((int)($e['uid'] ?? 0) === $win) { $nick = (string)($e['nick'] ?? ''); break; }
    }
    $cfg['result']['draw'] = [
        'uid'   => $win,
        'nick'  => $nick !== '' ? $nick : ('选手#' . $win),
        'at'    => now_str(),
        'seed'  => $seed,
        'pool'  => $hits,
    ];
    if (!guess_write($cfg)) err('保存失败，请检查赛事数据目录写权限', 500);
    $players = load_players();
    $m       = load_matches();
    $umap    = users_map(load_users());
    ok([
        'message' => '抽奖完成：' . $cfg['result']['draw']['nick'] . ' 获得' . (string)$cfg['prize'],
        'draw'    => $cfg['result']['draw'],
        'guess'   => guess_admin_view($cfg, $players, $m, $umap),
    ]);
}

/* ---------- 删除单条竞猜（主办方）：处理明显刷票 / 误投 ---------- */
if ($action === 'guess_del_entry' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $uid = (int)($body['uid'] ?? 0);
    if ($uid <= 0) err('缺少选手 uid');
    $cfg = guess_read();
    $entries = (array)$cfg['entries'];
    $found = false;
    foreach ($entries as $k => $e) { if ((int)($e['uid'] ?? 0) === $uid) { unset($entries[$k]); $found = true; } }
    if (!$found) err('没有找到该选手的竞猜记录');
    $cfg['entries'] = $entries;
    if (!guess_write($cfg)) err('保存失败，请检查赛事数据目录写权限', 500);
    $players = load_players();
    $m       = load_matches();
    $umap    = users_map(load_users());
    ok(['message' => '已删除该条竞猜', 'guess' => guess_admin_view($cfg, $players, $m, $umap)]);
}

/* ---------- 重置竞猜（主办方）：清空票与结算，配置保留 ---------- */
if ($action === 'guess_reset' && $method === 'POST') {
    need_admin();
    $body = json_decode(file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
    $cfg = guess_read();
    if (!empty($body['clear_entries'])) { $cfg['entries'] = []; }
    $cfg['result'] = null;
    if (!guess_write($cfg)) err('保存失败，请检查赛事数据目录写权限', 500);
    $players = load_players();
    $m       = load_matches();
    $umap    = users_map(load_users());
    ok(['message' => !empty($body['clear_entries']) ? '已清空竞猜记录并重置结算' : '已重置结算结果',
        'guess' => guess_admin_view($cfg, $players, $m, $umap)]);
}

respond(['ok' => false, 'message' => '未知操作 action=' . $action], 404);
