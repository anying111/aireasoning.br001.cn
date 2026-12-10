<?php
/**
 * 微信网页授权登录 —— 公共函数库
 *
 * 供 api/wx_login.php、api/wx_callback.php、api/tournament.php 共用。
 * 账号库沿用 data/users.json，绑定字段写在用户记录上：
 *   wxid  微信 openid（同一公众号下唯一）
 *   wxu   unionid（有则记录，便于多端打通）
 *   wxnick 授权时拿到的微信昵称
 *   wxt   绑定时间
 */

const WX_KEEP_COOKIE = 'hs_keep';   // 与 tournament.php 保持一致（30 天免登录）
const WX_KEEP_DAYS   = 30;

/* ================= 配置 / 日志 ================= */

function wx_cfg() {
    static $cfg = null;
    if ($cfg === null) {
        $f = __DIR__ . '/wx_config.php';
        $c = is_file($f) ? (array)(require $f) : [];
        $cfg = array_merge([
            'enable'      => false,
            'appid'       => '',
            'secret'      => '',
            'scope'       => 'snsapi_userinfo',
            'proxy'       => '',
            'wechat_only' => true,
            'scheme'      => '',
            'debug'       => false,
        ], $c);
    }
    return $cfg;
}

function wx_enabled() {
    $c = wx_cfg();
    return !empty($c['enable']) && !empty($c['appid']) && !empty($c['secret']);
}

function wx_log($msg) {
    $c = wx_cfg();
    if (empty($c['debug'])) return;
    $file = __DIR__ . '/../data/wx_debug.log';
    if (!is_dir(dirname($file))) return;
    @file_put_contents($file, '[' . date('Y-m-d H:i:s') . '] ' . $msg . PHP_EOL, FILE_APPEND);
}

/* ================= 会话（与 tournament.php 完全一致的 session 配置） ================= */

function wx_session_start() {
    if (session_status() === PHP_SESSION_ACTIVE) return;
    $sessDir = __DIR__ . '/../data/session';
    if ((is_dir($sessDir) || @mkdir($sessDir, 0775, true)) && is_writable($sessDir)) {
        ini_set('session.save_path', $sessDir);
    }
    ini_set('session.gc_maxlifetime', WX_KEEP_DAYS * 86400);
    @session_set_cookie_params(WX_KEEP_DAYS * 86400, '/', '', false, true);
    @session_start();
}

/* 当前登录 uid（兼容 tournament.php 的长期令牌） */
function wx_logged_uid() {
    if (isset($_SESSION['tu_uid']) && (int)$_SESSION['tu_uid'] > 0) return (int)$_SESSION['tu_uid'];
    $k = wx_keep_get();
    if ($k && !empty($k['uid'])) return (int)$k['uid'];
    return 0;
}

/* ================= URL / 跳转 ================= */

function wx_is_wechat() {
    return isset($_SERVER['HTTP_USER_AGENT']) && stripos($_SERVER['HTTP_USER_AGENT'], 'MicroMessenger') !== false;
}

function wx_scheme() {
    $c = wx_cfg();
    if (!empty($c['scheme'])) return $c['scheme'];
    return ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (!empty($_SERVER['HTTP_X_FORWARDED_PROTO']) && $_SERVER['HTTP_X_FORWARDED_PROTO'] === 'https'))
        ? 'https' : 'http';
}

/** 站点根路径（部署在子目录时如 /hearthstone，根目录部署时为 ''） */
function wx_base() {
    $dir = str_replace('\\', '/', dirname(isset($_SERVER['SCRIPT_NAME']) ? $_SERVER['SCRIPT_NAME'] : ''));
    $up  = rtrim(str_replace('\\', '/', dirname($dir === '/' ? '/' : $dir)), '/');
    return ($up === '/' || $up === '.') ? '' : $up;
}

/** 站内相对路径 → 站内绝对路径（本身已是绝对路径时原样返回） */
function wx_path($rel) {
    $rel = (string)$rel;
    if ($rel === '') return rtrim(wx_base(), '/') . '/';
    if (strncmp($rel, '/', 1) === 0) return $rel;
    return wx_base() . '/' . ltrim($rel, '/');
}

/** 站内相对路径 → 完整 URL */
function wx_abs_url($rel) {
    $host = isset($_SERVER['HTTP_HOST']) ? $_SERVER['HTTP_HOST'] : 'localhost';
    return wx_scheme() . '://' . $host . wx_path($rel);
}

/**
 * 校验回跳地址：必须与本站同源，防止被跳到外部站点
 * 合法输入：'tournaments.html'、'/hearthstone/tournaments.html?x=1'、'https://本站/tournaments.html'
 */
function wx_safe_back($back, $default = 'tournaments.html') {
    $back = is_string($back) ? trim($back) : '';
    $back = preg_replace('/[\x00-\x1F\x7F]/u', '', $back);
    if ($back === '') return $default;
    // 禁止协议相对地址与含反斜杠的畸形地址
    if (strpos($back, '\\') !== false) return $default;
    if (strncmp($back, '//', 2) === 0) return $default;

    if (preg_match('#^https?://#i', $back)) {
        $p = @parse_url($back);
        $host = isset($_SERVER['HTTP_HOST']) ? $_SERVER['HTTP_HOST'] : '';
        if (!$p || empty($p['host']) || strcasecmp($p['host'], $host) !== 0) return $default;
        $path = isset($p['path']) ? $p['path'] : '/';
        return $path . (isset($p['query']) && $p['query'] !== '' ? '?' . $p['query'] : '');
    }
    if (strncmp($back, '/', 1) === 0) return $back;
    // 相对路径：按站点根目录解析
    return wx_path($back);
}

/** 给 URL 追加（或覆盖）一个查询参数 */
function wx_with_param($url, $key, $val) {
    $qpos = strpos($url, '?');
    $base = $qpos === false ? $url : substr($url, 0, $qpos);
    $q = [];
    if ($qpos !== false) parse_str(substr($url, $qpos + 1), $q);
    $q[$key] = $val;
    return $base . '?' . http_build_query($q);
}

function wx_redirect($url) {
    if (!headers_sent()) header('Location: ' . $url, true, 302);
    else echo '<script>location.href=' . json_encode($url, JSON_UNESCAPED_SLASHES) . ';</script>';
    exit;
}

/* ================= 网络请求 ================= */

function wx_http_get($url, $timeout = 10) {
    if (function_exists('curl_init')) {
        $ch = curl_init();
        curl_setopt($ch, CURLOPT_URL, $url);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
        curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, false);
        curl_setopt($ch, CURLOPT_TIMEOUT, $timeout);
        $res = curl_exec($ch);
        $err = curl_error($ch);
        curl_close($ch);
        if ($res === false || $res === '') {
            wx_log('[HTTP] 请求失败: ' . $err . ' | ' . preg_replace('/secret=[^&]+/', 'secret=***', $url));
            return null;
        }
        return $res;
    }
    $ctx = stream_context_create(['http' => ['method' => 'GET', 'timeout' => $timeout, 'ignore_errors' => true]]);
    $res = @file_get_contents($url, false, $ctx);
    return $res === false ? null : $res;
}

/** 用 code 换取 openid / access_token */
function wx_oauth_token($code) {
    $c = wx_cfg();
    $url = 'https://api.weixin.qq.com/sns/oauth2/access_token'
        . '?appid=' . urlencode($c['appid'])
        . '&secret=' . urlencode($c['secret'])
        . '&code=' . urlencode($code)
        . '&grant_type=authorization_code';
    $raw = wx_http_get($url);
    $d = $raw === null ? null : json_decode($raw, true);
    if (!is_array($d) || empty($d['openid'])) {
        $errcode = is_array($d) && isset($d['errcode']) ? $d['errcode'] : 'network';
        wx_log('[TOKEN] 换取失败 errcode=' . $errcode . ' body=' . substr((string)$raw, 0, 300));
        return ['errcode' => $errcode, 'errmsg' => is_array($d) && isset($d['errmsg']) ? $d['errmsg'] : 'network_error'];
    }
    wx_log('[TOKEN] openid 获取成功: ' . substr($d['openid'], 0, 10) . '...');
    return ['openid' => $d['openid'], 'unionid' => isset($d['unionid']) ? $d['unionid'] : '', 'access_token' => isset($d['access_token']) ? $d['access_token'] : ''];
}

/** snsapi_userinfo 下拉取微信昵称 / 头像（失败不影响登录） */
function wx_oauth_userinfo($accessToken, $openid) {
    if ($accessToken === '' || $openid === '') return null;
    $url = 'https://api.weixin.qq.com/sns/userinfo?access_token=' . urlencode($accessToken)
        . '&openid=' . urlencode($openid) . '&lang=zh_CN';
    $raw = wx_http_get($url);
    $d = $raw === null ? null : json_decode($raw, true);
    if (!is_array($d) || empty($d['openid'])) {
        wx_log('[USERINFO] 拉取失败 body=' . substr((string)$raw, 0, 200));
        return null;
    }
    return [
        'nick'   => isset($d['nickname']) ? (string)$d['nickname'] : '',
        'avatar' => isset($d['headimgurl']) ? (string)$d['headimgurl'] : '',
    ];
}

/* ================= 账号库读写 ================= */

function wx_users_file() {
    return __DIR__ . '/../data/users.json';
}

function wx_load_users() {
    $f = wx_users_file();
    if (!is_file($f)) return ['seq' => 0, 'users' => []];
    $d = json_decode((string)file_get_contents($f), true);
    return (is_array($d) && isset($d['users']) && is_array($d['users'])) ? $d : ['seq' => 0, 'users' => []];
}

function wx_save_users($users) {
    $fp = @fopen(wx_users_file(), 'c+');
    if (!$fp) return false;
    $ok = false;
    if (flock($fp, LOCK_EX)) {
        ftruncate($fp, 0);
        rewind($fp);
        fwrite($fp, json_encode($users, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
        fflush($fp);
        flock($fp, LOCK_UN);
        $ok = true;
    }
    fclose($fp);
    return $ok;
}

/** 按 openid / unionid 找用户，返回引用下标；找不到返回 -1 */
function wx_index_by_wx($users, $openid, $unionid = '') {
    if ($unionid !== '') {
        foreach ($users['users'] as $i => $u) {
            if (!empty($u['wxu']) && $u['wxu'] === $unionid) return $i;
        }
    }
    if ($openid !== '') {
        foreach ($users['users'] as $i => $u) {
            if (!empty($u['wxid']) && $u['wxid'] === $openid) return $i;
        }
    }
    return -1;
}

function wx_index_by_id($users, $uid) {
    foreach ($users['users'] as $i => $u) {
        if ((int)$u['id'] === (int)$uid) return $i;
    }
    return -1;
}

function wx_display_name($u) {
    if (!empty($u['nick'])) return $u['nick'];
    if (!empty($u['u'])) return $u['u'];
    return '玩家';
}

/** 把微信身份写入指定账号 */
function wx_attach(&$users, $idx, $openid, $unionid, $nick) {
    $users['users'][$idx]['wxid'] = $openid;
    if ($unionid !== '') $users['users'][$idx]['wxu'] = $unionid;
    if ($nick !== '') $users['users'][$idx]['wxnick'] = $nick;
    $users['users'][$idx]['wxt'] = date('Y-m-d H:i:s');
}

function wx_detach(&$users, $idx) {
    unset($users['users'][$idx]['wxid'], $users['users'][$idx]['wxu'], $users['users'][$idx]['wxt']);
}

/** 用户是否设置了可用密码（随机密码的账号返回 true，仅用于展示判断） */
function wx_has_password($u) {
    return !empty($u['p']);
}

/* ================= 登录态签发 ================= */

/** 30 天免登录令牌（与 tournament.php 的 keep.json 结构一致） */
function wx_keep_issue($uid, $isAdmin) {
    $keepFile = __DIR__ . '/../data/keep.json';
    if (!is_dir(dirname($keepFile))) return;
    /* 读改写必须在同一把锁内完成：否则并发登录会用旧内容整体覆盖，
       抹掉别人刚签发的令牌（表现为「记住登录」随机失效） */
    $tok = function_exists('random_bytes')
        ? bin2hex(random_bytes(16))
        : md5(uniqid('', true) . microtime(true) . mt_rand());
    $fp = @fopen($keepFile, 'c+');
    if (!$fp) return;
    if (flock($fp, LOCK_EX)) {
        rewind($fp);
        $d = json_decode((string)stream_get_contents($fp), true);
        if (!is_array($d) || !isset($d['list']) || !is_array($d['list'])) $d = ['list' => []];
        foreach ($d['list'] as $k => $v) {
            if (empty($v['exp']) || (int)$v['exp'] < time()) unset($d['list'][$k]);
        }
        $d['list'][$tok] = ['uid' => (int)$uid, 'admin' => !empty($isAdmin) ? 1 : 0, 'exp' => time() + WX_KEEP_DAYS * 86400];
        ftruncate($fp, 0); rewind($fp);
        fwrite($fp, json_encode($d, JSON_UNESCAPED_UNICODE));
        fflush($fp); flock($fp, LOCK_UN);
    }
    fclose($fp);
    setcookie(WX_KEEP_COOKIE, $tok, time() + WX_KEEP_DAYS * 86400, '/', '', false, true);
}

function wx_keep_get() {
    if (empty($_COOKIE[WX_KEEP_COOKIE])) return null;
    $tok = (string)$_COOKIE[WX_KEEP_COOKIE];
    if (!preg_match('/^[a-f0-9]{32}$/', $tok)) return null;
    $keepFile = __DIR__ . '/../data/keep.json';
    if (!is_file($keepFile)) return null;
    $d = json_decode((string)file_get_contents($keepFile), true);
    if (!is_array($d) || !isset($d['list'][$tok])) return null;
    $rec = $d['list'][$tok];
    if (empty($rec['exp']) || (int)$rec['exp'] < time()) return null;
    return ['uid' => (int)$rec['uid'], 'admin' => !empty($rec['admin'])];
}

/** 签发登录态：PHP session + 30 天令牌 */
function wx_login_as($u) {
    wx_session_start();
    if (session_status() === PHP_SESSION_ACTIVE) @session_regenerate_id(true);
    $uid = (int)$u['id'];
    $_SESSION['tu_uid'] = $uid;
    $isAdmin = !empty($u['adm']);
    if ($isAdmin) $_SESSION['hs_admin'] = true;
    wx_keep_issue($uid, $isAdmin);
    wx_log('[LOGIN] uid=' . $uid . ' name=' . $u['u'] . ' admin=' . ($isAdmin ? 1 : 0));
}

/* ================= 待绑定票据（openid 暂存于 session） ================= */

function wx_pending_set($openid, $unionid, $nick) {
    wx_session_start();
    $_SESSION['wx_pending'] = ['openid' => $openid, 'unionid' => $unionid, 'nick' => $nick, 'time' => time()];
}

function wx_pending_get() {
    wx_session_start();
    if (empty($_SESSION['wx_pending']) || !is_array($_SESSION['wx_pending'])) return null;
    $p = $_SESSION['wx_pending'];
    if (empty($p['openid'])) return null;
    if (empty($p['time']) || time() - (int)$p['time'] > 1800) {   // 30 分钟有效
        unset($_SESSION['wx_pending']);
        return null;
    }
    return $p;
}

function wx_pending_clear() {
    wx_session_start();
    unset($_SESSION['wx_pending']);
}

/** 用户记录里的微信绑定信息（供接口输出） */
function wx_user_wx($u) {
    return [
        'bound' => !empty($u['wxid']),
        'nick'  => isset($u['wxnick']) ? (string)$u['wxnick'] : '',
        'time'  => isset($u['wxt']) ? (string)$u['wxt'] : '',
    ];
}
