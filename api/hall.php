<?php
/**
 * 名人堂 API —— api/hall.php
 *
 * 数据：data/hall.json（masters 大神 / gzh 公众号 / applications 用户申请）
 * 接口一览：
 *   公开：   GET  list                       名人堂数据（大神 + 公众号）
 *   登录：   GET  me                         当前登录 / 管理员 / 是否有待审核申请
 *            POST apply                     用户申请入堂（每人同时仅 1 条待审核）
 *   管理员： GET  admin_list                 申请列表 + 全量数据
 *            POST save_master               新增 / 编辑大神（id 为空 = 新增）
 *            POST del_master                删除大神
 *            POST save_gzh / del_gzh        公众号板块增删改
 *            POST approve / reject          通过 / 驳回用户申请
 *
 * 管理员判定：与赛事系统一致 —— 后台管理密码登录（hs_admin）或账号 adm=1。
 */

/* 会话配置与 tournament.php 完全一致（30 天） */
$sessDir = __DIR__ . '/../data/session';
if ((is_dir($sessDir) || @mkdir($sessDir, 0775, true)) && is_writable($sessDir)) {
    ini_set('session.save_path', $sessDir);
}
ini_set('session.gc_maxlifetime', 30 * 86400);
@session_set_cookie_params(30 * 86400, '/', '', false, true);
session_start();

header('Content-Type: application/json; charset=utf-8');

/* mbstring 缺失时的兜底（与 tournament.php 一致） */
if (!function_exists('mb_substr')) {
    function mb_substr($s, $start, $len = null) {
        preg_match_all('/./us', (string)$s, $m);
        $chars = $m[0];
        if ($len === null) $len = count($chars) - $start;
        return implode('', array_slice($chars, $start, $len));
    }
}
if (!function_exists('mb_strlen')) {
    function mb_strlen($s) {
        preg_match_all('/./us', (string)$s, $m);
        return count($m[0]);
    }
}

$hallFile = __DIR__ . '/../data/hall.json';
$usersFile = __DIR__ . '/../data/users.json';
$avatarDir = __DIR__ . '/../images/hall';

function respond($arr, $code = 200) { http_response_code($code); echo json_encode($arr, JSON_UNESCAPED_UNICODE); exit; }
function herr($msg, $code = 400) { respond(['ok' => false, 'message' => $msg], $code); }
function hok($payload = []) { respond(array_merge(['ok' => true], $payload)); }

function hall_read() {
    global $hallFile;
    $d = is_file($hallFile) ? json_decode((string)file_get_contents($hallFile), true) : null;
    if (!is_array($d)) $d = [];
    foreach (['seq' => 0, 'gzhSeq' => 0, 'masters' => [], 'gzh' => [], 'applications' => []] as $k => $v) {
        if (!isset($d[$k]) || !is_array($d[$k]) && $k !== 'seq' && $k !== 'gzhSeq') $d[$k] = $v;
    }
    return $d;
}

function hall_write($d) {
    global $hallFile;
    $fp = @fopen($hallFile, 'c+');
    if (!$fp) return false;
    $ok = false;
    if (flock($fp, LOCK_EX)) {
        ftruncate($fp, 0); rewind($fp);
        fwrite($fp, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
        fflush($fp); flock($fp, LOCK_UN);
        $ok = true;
    }
    fclose($fp);
    return $ok;
}

function clean($s, $max) {
    $s = is_string($s) ? trim($s) : '';
    $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/u', '', $s);
    return mb_substr($s, 0, $max);
}

/* ---------- 登录 / 管理员 ---------- */
function current_uid() {
    if (isset($_SESSION['tu_uid']) && (int)$_SESSION['tu_uid'] > 0) return (int)$_SESSION['tu_uid'];
    // 兼容长期令牌（与 tournament.php 的 keep.json 一致）
    if (!empty($_COOKIE['hs_keep']) && preg_match('/^[a-f0-9]{32}$/', $_COOKIE['hs_keep'])) {
        $keepFile = __DIR__ . '/../data/keep.json';
        if (is_file($keepFile)) {
            $k = json_decode((string)file_get_contents($keepFile), true);
            if (isset($k['list'][$_COOKIE['hs_keep']]) && (int)$k['list'][$_COOKIE['hs_keep']]['exp'] > time()) {
                return (int)$k['list'][$_COOKIE['hs_keep']]['uid'];
            }
        }
    }
    return 0;
}

function is_hall_admin() {
    if (!empty($_SESSION['hs_admin'])) return true;
    $uid = current_uid();
    if (!$uid) return false;
    global $usersFile;
    if (!is_file($usersFile)) return false;
    $users = json_decode((string)file_get_contents($usersFile), true);
    if (!isset($users['users']) || !is_array($users['users'])) return false;
    foreach ($users['users'] as $u) {
        if ((int)$u['id'] === $uid) return !empty($u['adm']);
    }
    return false;
}

function need_hall_admin() { if (!is_hall_admin()) herr('需要管理员权限，请先用管理员账号登录', 403); }

/* ---------- 头像保存（base64 dataURL → images/hall/） ---------- */
function save_avatar($dataUrl, $prefix) {
    global $avatarDir;
    $dataUrl = trim((string)$dataUrl);
    if ($dataUrl === '') return '';
    // 已是站内路径：直接沿用
    if (strpos($dataUrl, 'data:') !== 0) {
        if (!preg_match('#^[\w\-/]+\.(jpg|jpeg|png|webp|gif)$#i', $dataUrl)) herr('头像路径不合法');
        return $dataUrl;
    }
    if (!preg_match('#^data:image/(png|jpeg|jpg|webp);base64,#i', $dataUrl, $m)) herr('头像仅支持 jpg / png / webp');
    $ext = strtolower($m[1]) === 'jpeg' ? 'jpg' : strtolower($m[1]);
    $raw = base64_decode(preg_replace('#^data:image/[a-z]+;base64,#i', '', $dataUrl), true);
    if ($raw === false) herr('头像数据解析失败');
    if (strlen($raw) > 2 * 1024 * 1024) herr('头像图片过大（请小于 2MB）');
    if (!is_dir($avatarDir)) @mkdir($avatarDir, 0775, true);
    $name = $prefix . substr(md5($raw . microtime()), 0, 8) . '.' . $ext;
    if (!@file_put_contents($avatarDir . '/' . $name, $raw)) herr('头像保存失败，请检查 images/hall 写权限', 500);
    return 'images/hall/' . $name;
}

/* ---------- 组装输出 ---------- */
function master_out($m) {
    return [
        'id' => (int)$m['id'],
        'name' => (string)$m['name'],
        'tag' => (string)($m['tag'] ?? ''),
        'sig' => (string)($m['sig'] ?? ''),
        'bio' => (string)($m['bio'] ?? ''),
        'layout' => in_array($m['layout'] ?? 'card', ['card', 'feature', 'photo', 'quote'], true) ? $m['layout'] : 'card',
        'avatar' => (string)($m['avatar'] ?? ''),
        'quote' => (string)($m['quote'] ?? ''),
        'quoteIco' => (string)($m['quoteIco'] ?? ''),
        'stream' => [
            'type' => (string)($m['stream']['type'] ?? 'off'),
            'text' => (string)($m['stream']['text'] ?? ''),
            'url' => (string)($m['stream']['url'] ?? ''),
        ],
    ];
}

function normalize_stream($body) {
    $url = clean($body['streamUrl'] ?? '', 300);
    $text = clean($body['streamText'] ?? '', 30);
    if ($url === '') {
        return ['type' => 'off', 'text' => $text !== '' ? $text : '暂未公开直播', 'url' => ''];
    }
    $type = 'live';
    if (stripos($url, 'huya.com') !== false) $type = 'huya';
    elseif (stripos($url, 'bilibili.com') !== false) $type = 'bili';
    elseif (stripos($url, 'douyin.com') !== false) $type = 'douyin';
    return ['type' => $type, 'text' => $text !== '' ? $text : '进入直播间', 'url' => $url];
}

$method = $_SERVER['REQUEST_METHOD'];
$action = isset($_REQUEST['action']) ? trim((string)$_REQUEST['action']) : '';
$body = [];
if ($method === 'POST') {
    $body = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($body)) $body = [];
}

/* ---------- 公开：列表 ---------- */
if ($action === 'list' && $method === 'GET') {
    $d = hall_read();
    hok([
        'masters' => array_values(array_map('master_out', $d['masters'])),
        'gzh' => array_values($d['gzh']),
    ]);
}

/* ---------- 登录态 ---------- */
if ($action === 'me' && $method === 'GET') {
    $uid = current_uid();
    $d = hall_read();
    $mine = 0;
    if ($uid) {
        foreach ($d['applications'] as $a) {
            if ((int)$a['uid'] === $uid && $a['status'] === 'pending') { $mine = 1; break; }
        }
    }
    hok(['uid' => $uid ?: null, 'admin' => is_hall_admin(), 'myPending' => $mine]);
}

/* ---------- 用户：申请入堂 ---------- */
if ($action === 'apply' && $method === 'POST') {
    $uid = current_uid();
    if (!$uid) herr('请先登录账号（赛事中心 / 个人中心可登录）', 401);
    $name = clean($body['name'] ?? '', 30);
    $tag = clean($body['tag'] ?? '', 40);
    $sig = clean($body['sig'] ?? '', 60);
    $bio = clean($body['bio'] ?? '', 1000);
    $url = clean($body['streamUrl'] ?? '', 300);
    if ($name === '' || mb_strlen($name) < 2) herr('请填写名称（2 个以上字符）');
    if ($tag === '') herr('请填写标签（如：⚡ 某某战队队长）');
    if ($bio === '' && $sig === '') herr('宣言与简介至少填写一项');
    $d = hall_read();
    foreach ($d['applications'] as $a) {
        if ((int)$a['uid'] === $uid && $a['status'] === 'pending') herr('你已有一条待审核的申请，请耐心等待管理员审核');
    }
    $app = [
        'id' => (int)$d['seq'] + 1,
        'uid' => $uid,
        'uname' => '',          // 管理员可在审核时看到申请人账号
        'name' => $name,
        'tag' => $tag,
        'sig' => $sig,
        'bio' => $bio,
        'streamUrl' => $url,
        'avatar' => isset($body['avatar']) ? save_avatar($body['avatar'], 'hall-a') : '',
        'status' => 'pending',
        'time' => date('Y-m-d H:i:s'),
    ];
    $d['seq'] = $app['id'];
    $d['applications'][] = $app;
    if (!hall_write($d)) herr('保存失败，请检查 data/ 目录写权限', 500);
    hok(['message' => '申请已提交，等待管理员审核']);
}

/* ---------- 管理员：列表（含申请） ---------- */
if ($action === 'admin_list' && $method === 'GET') {
    need_hall_admin();
    $d = hall_read();
    global $usersFile;
    $apps = [];
    foreach ($d['applications'] as $a) {
        if (($a['status'] ?? '') !== 'pending') continue;
        $uname = '';
        if (is_file($usersFile)) {
            $users = json_decode((string)file_get_contents($usersFile), true);
            foreach (($users['users'] ?? []) as $u) {
                if ((int)$u['id'] === (int)$a['uid']) { $uname = $u['u']; break; }
            }
        }
        $apps[] = [
            'id' => (int)$a['id'], 'uid' => (int)$a['uid'], 'uname' => $uname,
            'name' => $a['name'], 'tag' => $a['tag'] ?? '', 'sig' => $a['sig'] ?? '',
            'bio' => $a['bio'] ?? '', 'streamUrl' => $a['streamUrl'] ?? '',
            'avatar' => $a['avatar'] ?? '', 'time' => $a['time'] ?? '',
        ];
    }
    hok([
        'applications' => $apps,
        'masters' => array_values(array_map('master_out', $d['masters'])),
        'gzh' => array_values($d['gzh']),
    ]);
}

/* ---------- 管理员：新增 / 编辑大神 ---------- */
if ($action === 'save_master' && $method === 'POST') {
    need_hall_admin();
    $name = clean($body['name'] ?? '', 30);
    if ($name === '' || mb_strlen($name) < 2) herr('名称需为 2 个以上字符');
    $d = hall_read();
    $id = (int)($body['id'] ?? 0);
    $rec = [
        'name' => $name,
        'tag' => clean($body['tag'] ?? '', 40),
        'sig' => clean($body['sig'] ?? '', 60),
        'bio' => clean($body['bio'] ?? '', 1000),
        'layout' => in_array($body['layout'] ?? 'card', ['card', 'feature', 'photo', 'quote'], true) ? $body['layout'] : 'card',
        'quote' => clean($body['quote'] ?? '', 100),
        'quoteIco' => clean($body['quoteIco'] ?? '', 8),
        'stream' => normalize_stream($body),
        'time' => date('Y-m-d H:i:s'),
    ];
    if ($id > 0) {
        $found = false;
        foreach ($d['masters'] as $i => $m) {
            if ((int)$m['id'] === $id) {
                // 未传新头像时保留原图（photo/feature 布局不能丢图）
                $rec['avatar'] = isset($body['avatar']) ? save_avatar($body['avatar'], 'hall-m') : (string)($m['avatar'] ?? '');
                if ($rec['layout'] === 'photo' && $rec['avatar'] === '') $rec['avatar'] = (string)($m['avatar'] ?? '');
                $rec['id'] = $id;
                $d['masters'][$i] = $rec;
                $found = true;
                break;
            }
        }
        if (!$found) herr('找不到该条目（可能已被删除）', 404);
    } else {
        $rec['avatar'] = isset($body['avatar']) ? save_avatar($body['avatar'], 'hall-m') : '';
        if (in_array($rec['layout'], ['photo', 'feature'], true) && $rec['avatar'] === '') {
            herr('该展示样式需要上传一张图片（头像 / 队标 / 照片）');
        }
        $rec['id'] = (int)$d['seq'] + 1;
        $d['seq'] = $rec['id'];
        $d['masters'][] = $rec;
    }
    if (!hall_write($d)) herr('保存失败，请检查 data/ 目录写权限', 500);
    hok(['message' => '已保存', 'masters' => array_values(array_map('master_out', $d['masters']))]);
}

/* ---------- 管理员：删除大神 ---------- */
if ($action === 'del_master' && $method === 'POST') {
    need_hall_admin();
    $id = (int)($body['id'] ?? 0);
    $d = hall_read();
    $d['masters'] = array_values(array_filter($d['masters'], function ($m) use ($id) { return (int)$m['id'] !== $id; }));
    if (!hall_write($d)) herr('保存失败，请检查 data/ 目录写权限', 500);
    hok(['message' => '已删除']);
}

/* ---------- 管理员：公众号板块 ---------- */
if ($action === 'save_gzh' && $method === 'POST') {
    need_hall_admin();
    $name = clean($body['name'] ?? '', 30);
    if ($name === '') herr('请填写公众号名称');
    $d = hall_read();
    $rec = [
        'name' => $name,
        'desc' => clean($body['desc'] ?? '', 500),
        'tagline' => clean($body['tagline'] ?? '', 100),
        'time' => date('Y-m-d H:i:s'),
    ];
    $id = (int)($body['id'] ?? 0);
    if ($id > 0) {
        $found = false;
        foreach ($d['gzh'] as $i => $g) {
            if ((int)$g['id'] === $id) {
                $rec['id'] = $id;
                $rec['avatar'] = isset($body['avatar']) ? save_avatar($body['avatar'], 'hall-g') : (string)($g['avatar'] ?? '');
                $d['gzh'][$i] = $rec;
                $found = true;
                break;
            }
        }
        if (!$found) herr('找不到该条目（可能已被删除）', 404);
    } else {
        $rec['avatar'] = isset($body['avatar']) ? save_avatar($body['avatar'], 'hall-g') : '';
        $rec['id'] = (int)$d['gzhSeq'] + 1;
        $d['gzhSeq'] = $rec['id'];
        $d['gzh'][] = $rec;
    }
    if (!hall_write($d)) herr('保存失败，请检查 data/ 目录写权限', 500);
    hok(['message' => '已保存', 'gzh' => array_values($d['gzh'])]);
}

if ($action === 'del_gzh' && $method === 'POST') {
    need_hall_admin();
    $id = (int)($body['id'] ?? 0);
    $d = hall_read();
    $d['gzh'] = array_values(array_filter($d['gzh'], function ($g) use ($id) { return (int)$g['id'] !== $id; }));
    if (!hall_write($d)) herr('保存失败，请检查 data/ 目录写权限', 500);
    hok(['message' => '已删除']);
}

/* ---------- 管理员：审核申请 ---------- */
if ($action === 'approve' && $method === 'POST') {
    need_hall_admin();
    $id = (int)($body['id'] ?? 0);
    $d = hall_read();
    $idx = -1;
    foreach ($d['applications'] as $i => $a) {
        if ((int)$a['id'] === $id && ($a['status'] ?? '') === 'pending') { $idx = $i; break; }
    }
    if ($idx === -1) herr('找不到该申请（可能已被处理）', 404);
    $a = $d['applications'][$idx];
    $master = [
        'id' => (int)$d['seq'] + 1,
        'name' => clean($body['name'] ?? $a['name'], 30),
        'tag' => clean($body['tag'] ?? $a['tag'], 40),
        'sig' => clean($body['sig'] ?? $a['sig'], 60),
        'bio' => clean($body['bio'] ?? $a['bio'], 1000),
        'layout' => !empty($a['avatar']) ? 'feature' : 'card',
        'avatar' => (string)($a['avatar'] ?? ''),
        'quote' => '', 'quoteIco' => '',
        'stream' => normalize_stream(['streamUrl' => $a['streamUrl'] ?? '']),
        'time' => date('Y-m-d H:i:s'),
    ];
    $d['seq'] = $master['id'];
    $d['masters'][] = $master;
    $d['applications'][$idx]['status'] = 'approved';
    if (!hall_write($d)) herr('保存失败，请检查 data/ 目录写权限', 500);
    hok(['message' => '已通过申请，「' . $master['name'] . '」已加入名人堂']);
}

if ($action === 'reject' && $method === 'POST') {
    need_hall_admin();
    $id = (int)($body['id'] ?? 0);
    $d = hall_read();
    $found = false;
    foreach ($d['applications'] as $i => $a) {
        if ((int)$a['id'] === $id && ($a['status'] ?? '') === 'pending') {
            $d['applications'][$i]['status'] = 'rejected';
            $found = true;
            break;
        }
    }
    if (!$found) herr('找不到该申请（可能已被处理）', 404);
    if (!hall_write($d)) herr('保存失败，请检查 data/ 目录写权限', 500);
    hok(['message' => '已驳回该申请']);
}

herr('未知操作 action=' . $action, 404);
