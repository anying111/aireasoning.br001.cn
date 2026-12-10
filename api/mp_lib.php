<?php
/**
 * 小程序接入 —— 公共函数库  api/mp_lib.php
 *
 * 与网站端的关系：
 *   - 账号库沿用 data/users.json（复用 wx_lib.php 的读写函数）。
 *   - 小程序 openid 与公众号 openid 是两个不同体系（不同 AppID），
 *     因此在用户记录上新增字段：
 *       mpid  小程序 openid      mpt  绑定时间
 *   - 登录态使用自签 JWT（HS256，payload.platform='wechat'），不依赖 Cookie。
 *   - 代理业务接口时通过「session 桥接」把 JWT 身份注入原有 session 体系，
 *     业务代码（tournament.php / hall.php 等）无需任何改动。
 */

require_once __DIR__ . '/wx_lib.php';

const MP_LINK_TTL    = 600;   // 绑定码有效期（秒）
const MP_LINK_TRIES  = 5;     // 每个绑定码最大尝试次数

/* ================= 配置 / 日志 ================= */

function mp_cfg() {
    static $cfg = null;
    if ($cfg === null) {
        $f = __DIR__ . '/mp_config.php';
        $c = is_file($f) ? (array)(require $f) : [];
        $cfg = array_merge([
            'enable'        => false,
            'mp_appid'      => '',
            'mp_secret'     => '',
            'jwt_secret'    => '',
            'jwt_ttl'       => 7200,
            'internal_base' => '',
            'proxy_allow'   => ['api/tournament.php'],
            'gateway_key'   => '',
            'debug'         => false,
        ], $c);
    }
    return $cfg;
}

function mp_enabled() {
    $c = mp_cfg();
    return !empty($c['enable']) && $c['mp_appid'] !== '' && $c['mp_secret'] !== '';
}

function mp_log($msg) {
    $c = mp_cfg();
    if (empty($c['debug'])) return;
    $file = __DIR__ . '/../data/mp_debug.log';
    if (!is_dir(dirname($file))) return;
    @file_put_contents($file, '[' . date('Y-m-d H:i:s') . '] ' . $msg . PHP_EOL, FILE_APPEND);
}

/* ================= JWT（HS256，无外部依赖） ================= */

function mp_b64url($bin) { return rtrim(strtr(base64_encode($bin), '+/', '-_'), '='); }
function mp_b64url_dec($str) {
    $pad = strlen($str) % 4;
    if ($pad) $str .= str_repeat('=', 4 - $pad);
    return base64_decode(strtr($str, '-_', '+/'));
}

/** 签发 JWT。$uid=0 表示「已取到 openid 但尚未绑定账号」 */
function mp_jwt_issue($uid, $admin, $openid) {
    $c = mp_cfg();
    if ($c['jwt_secret'] === '') {
        mp_log('[JWT] jwt_secret 未配置，拒绝签发');
        return null;
    }
    $now = time();
    $payload = [
        'pf'  => 'wechat',          // 平台标记：小程序请求
        'uid' => (int)$uid,
        'adm' => !empty($admin) ? 1 : 0,
        'op'  => $openid,           // 用于 bind/unbind 定位 openid
        'iat' => $now,
        'exp' => $now + (int)$c['jwt_ttl'],
        'jti' => mp_b64url(random_bytes(8)),
    ];
    $h = mp_b64url(json_encode(['alg' => 'HS256', 'typ' => 'JWT']));
    $p = mp_b64url(json_encode($payload, JSON_UNESCAPED_UNICODE));
    $sig = mp_b64url(hash_hmac('sha256', $h . '.' . $p, $c['jwt_secret'], true));
    return $h . '.' . $p . '.' . $sig;
}

/** 校验 JWT，成功返回 payload，失败返回 null */
function mp_jwt_verify($token) {
    $c = mp_cfg();
    if ($c['jwt_secret'] === '' || !is_string($token)) return null;
    $parts = explode('.', $token);
    if (count($parts) !== 3) return null;
    list($h, $p, $s) = $parts;
    $want = mp_b64url(hash_hmac('sha256', $h . '.' . $p, $c['jwt_secret'], true));
    if (!hash_equals($want, $s)) return null;
    $payload = json_decode(mp_b64url_dec($p), true);
    if (!is_array($payload) || ($payload['pf'] ?? '') !== 'wechat') return null;
    if (empty($payload['exp']) || (int)$payload['exp'] < time()) return null;
    if (empty($payload['op'])) return null;
    return $payload;
}

/** 从请求头取 Bearer token，返回 payload 或 null */
function mp_auth() {
    $hdr = isset($_SERVER['HTTP_AUTHORIZATION']) ? $_SERVER['HTTP_AUTHORIZATION']
         : (isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION']) ? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] : '');
    if ($hdr === '' && function_exists('apache_request_headers')) {
        $all = apache_request_headers();
        foreach ($all as $k => $v) {
            if (strcasecmp($k, 'Authorization') === 0) { $hdr = $v; break; }
        }
    }
    if (!preg_match('/^Bearer\s+(\S+)$/i', trim($hdr), $m)) return null;
    return mp_jwt_verify($m[1]);
}

/* ================= 微信 code2session ================= */

function mp_code2session($jsCode) {
    $c = mp_cfg();
    $url = 'https://api.weixin.qq.com/sns/jscode2session'
        . '?appid=' . urlencode($c['mp_appid'])
        . '&secret=' . urlencode($c['mp_secret'])
        . '&js_code=' . urlencode($jsCode)
        . '&grant_type=authorization_code';
    $raw = wx_http_get($url);
    $d = $raw === null ? null : json_decode($raw, true);
    if (!is_array($d) || empty($d['openid'])) {
        $errcode = is_array($d) && isset($d['errcode']) ? $d['errcode'] : 'network';
        mp_log('[CODE2SESSION] 失败 errcode=' . $errcode . ' body=' . substr((string)$raw, 0, 300));
        return ['errcode' => $errcode, 'errmsg' => is_array($d) && isset($d['errmsg']) ? $d['errmsg'] : 'network_error'];
    }
    mp_log('[CODE2SESSION] openid=' . substr($d['openid'], 0, 10) . '...');
    return ['openid' => $d['openid'], 'session_key' => isset($d['session_key']) ? $d['session_key'] : ''];
}

/* ================= 账号库：小程序 openid 绑定 ================= */

/** 按小程序 openid 找用户下标；找不到返回 -1 */
function mp_index_by_mpid($users, $openid) {
    if ($openid === '') return -1;
    foreach ($users['users'] as $i => $u) {
        if (!empty($u['mpid']) && $u['mpid'] === $openid) return $i;
    }
    return -1;
}

/** 把小程序 openid 写入指定账号 */
function mp_attach(&$users, $idx, $openid) {
    $users['users'][$idx]['mpid'] = $openid;
    $users['users'][$idx]['mpt']  = date('Y-m-d H:i:s');
}

function mp_detach(&$users, $idx) {
    unset($users['users'][$idx]['mpid'], $users['users'][$idx]['mpt']);
}

/** 用户记录里的小程序绑定信息（供接口输出） */
function mp_user_mp($u) {
    return [
        'bound' => !empty($u['mpid']),
        'time'  => isset($u['mpt']) ? (string)$u['mpt'] : '',
    ];
}

/* ================= 绑定码（data/mp_link.json） ================= */

function mp_link_file() { return __DIR__ . '/../data/mp_link.json'; }

function mp_link_load() {
    $f = mp_link_file();
    $d = is_file($f) ? json_decode((string)file_get_contents($f), true) : null;
    if (!is_array($d) || !isset($d['codes']) || !is_array($d['codes'])) $d = ['codes' => []];
    return $d;
}

function mp_link_save($d) {
    $fp = @fopen(mp_link_file(), 'c+');
    if (!$fp) return false;
    $ok = false;
    if (flock($fp, LOCK_EX)) {
        ftruncate($fp, 0); rewind($fp);
        fwrite($fp, json_encode($d, JSON_UNESCAPED_UNICODE));
        fflush($fp); flock($fp, LOCK_UN);
        $ok = true;
    }
    fclose($fp);
    return $ok;
}

/** 清理过期绑定码 */
function mp_link_gc(&$d) {
    foreach ($d['codes'] as $k => $v) {
        if (empty($v['exp']) || (int)$v['exp'] < time()) unset($d['codes'][$k]);
    }
}

/** 生成绑定码：成功返回 8 位码，失败返回 null */
function mp_link_issue($uid) {
    $d = mp_link_load();
    mp_link_gc($d);
    // 同一 uid 旧码作废
    foreach ($d['codes'] as $k => $v) {
        if ((int)$v['uid'] === (int)$uid) unset($d['codes'][$k]);
    }
    $alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 去掉易混淆字符
    $code = '';
    for ($try = 0; $try < 20 && $code === ''; $try++) {
        $cand = '';
        for ($i = 0; $i < 8; $i++) $cand .= $alpha[random_int(0, strlen($alpha) - 1)];
        if (!isset($d['codes'][$cand])) $code = $cand;
    }
    if ($code === '') return null;
    $d['codes'][$code] = ['uid' => (int)$uid, 'exp' => time() + MP_LINK_TTL, 'tries' => 0];
    if (!mp_link_save($d)) return null;
    mp_log('[LINK] uid=' . $uid . ' 生成绑定码 ' . $code);
    return $code;
}

/**
 * 消费绑定码：成功返回 uid，失败返回错误码字符串。
 *  errcode: empty / expired / locked / invalid
 */
function mp_link_consume($code) {
    $code = strtoupper(trim((string)$code));
    if (!preg_match('/^[A-Z0-9]{8}$/', $code)) return 'invalid';
    $d = mp_link_load();
    mp_link_gc($d);
    if (!isset($d['codes'][$code])) return 'invalid';
    $rec = $d['codes'][$code];
    if (empty($rec['exp']) || (int)$rec['exp'] < time()) { unset($d['codes'][$code]); mp_link_save($d); return 'expired'; }
    if ((int)$rec['tries'] >= MP_LINK_TRIES) { unset($d['codes'][$code]); mp_link_save($d); return 'locked'; }
    // 消费即失效（一次性）
    unset($d['codes'][$code]);
    mp_link_save($d);
    return (int)$rec['uid'];
}

/* ================= session 桥接（代理转发用） ================= */

/**
 * 为指定 uid 建立一个与网站完全同配置的 session，写入登录态后关闭，
 * 返回 [session_name, session_id] 供转发请求携带 Cookie。
 */
function mp_bridge_session($uid, $admin) {
    wx_session_start();                       // 与 tournament.php 完全一致的 session 配置
    $_SESSION['tu_uid'] = (int)$uid;
    if ($admin) $_SESSION['hs_admin'] = true;
    $name = session_name();
    $sid  = session_id();
    session_write_close();                    // 落盘，随后内部 HTTP 请求凭 Cookie 读取
    return [$name, $sid];
}

/* ================= 内部 HTTP 转发 ================= */

function mp_internal_base() {
    $c = mp_cfg();
    if ($c['internal_base'] !== '') return rtrim($c['internal_base'], '/');
    $host = isset($_SERVER['HTTP_HOST']) ? $_SERVER['HTTP_HOST'] : '127.0.0.1';
    return wx_scheme() . '://' . $host;
}

/** 目标是否在白名单内（防目录穿越，只允许白名单里逐字匹配的路径） */
function mp_target_allowed($target) {
    $target = str_replace('\\', '/', trim((string)$target));
    $target = ltrim(preg_replace('#/+#', '/', $target), '/');
    $allow = (array)mp_cfg()['proxy_allow'];
    foreach ($allow as $a) {
        if (strcasecmp($target, ltrim(str_replace('\\', '/', $a), '/')) === 0) return $target;
    }
    return null;
}

/**
 * 内部转发一个业务请求。
 * $query  ：转发给上游的 query 字符串（不含 action=proxy 等网关参数）
 * $body   ：原始请求体（string，可为空）
 * 返回 ['status'=>int, 'body'=>string, 'ctype'=>string]
 */
function mp_forward($target, $method, $query, $body, $cookieName, $cookieSid) {
    $url = mp_internal_base() . '/' . ltrim($target, '/');
    if ($query !== '') $url .= (strpos($url, '?') === false ? '?' : '&') . $query;

    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $url);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method === 'POST' ? 'POST' : 'GET');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_HEADER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 25);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_SSL_VERIFYHOST, 0);
    $headers = [
        'Cookie: ' . $cookieName . '=' . $cookieSid,
        'X-Forwarded-For: ' . (isset($_SERVER['REMOTE_ADDR']) ? $_SERVER['REMOTE_ADDR'] : ''),
        'X-MP-Proxy: 1',
    ];
    if ($method === 'POST' && $body !== '') {
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    }
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    $res  = curl_exec($ch);
    $err  = curl_error($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $hsize = (int)curl_getinfo($ch, CURLINFO_HEADER_SIZE);
    curl_close($ch);

    if ($res === false) {
        mp_log('[FORWARD] 失败: ' . $err . ' | ' . $url);
        return ['status' => 502, 'body' => json_encode(['ok' => false, 'message' => '内部转发失败：' . $err], JSON_UNESCAPED_UNICODE), 'ctype' => 'application/json; charset=utf-8'];
    }
    $ctype = 'application/json; charset=utf-8';
    $rawHeaders = substr($res, 0, $hsize);
    if (preg_match('/^Content-Type:\s*(.+)$/mi', $rawHeaders, $m)) $ctype = trim($m[1]);
    $respBody = substr($res, $hsize);
    mp_log('[FORWARD] ' . $method . ' ' . $url . ' -> ' . $code);
    return ['status' => $code ?: 200, 'body' => $respBody, 'ctype' => $ctype];
}
