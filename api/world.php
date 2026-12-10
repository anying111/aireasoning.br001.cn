<?php
/**
 * 炉石传说世界冠军赛 · 战况数据代理
 *
 * 作用：定时抓取公开战况追踪站的赛果接口 → 落到本地缓存 data/world.json
 *       → 首页 js/world.js 读取后自动生成「完整赛程对阵」（小组赛 + 8 强 + 逐局战报）
 *
 * 部署要点：
 *   - 依赖 PHP 的 curl 扩展（没有时自动回退 file_get_contents，需 allow_url_fopen=On）
 *   - data 目录需可写（与其它 JSON 数据一样）
 *   - 默认缓存 WORLD_TTL 秒；缓存期内访问直接命中本地文件，不会拖慢首页
 *
 * 接口：
 *   GET api/world.php            读取（缓存期内直接返回本地缓存）
 *   GET api/world.php?refresh=1  强制重新抓取（60 秒内不重复抓取，失败自动回退旧缓存）
 */

/* 数据源与缓存配置：换数据源只改这里 */
define('WORLD_SOURCE', 'https://www.qifaapi.cc/world/api/data');   // 战况数据 JSON
define('WORLD_HOME',   'https://www.qifaapi.cc/world/');           // 原站页面（首页外链 / 嵌入用）
define('WORLD_TTL',    600);                                        // 缓存有效期（秒）
define('WORLD_MIN',    60);                                         // 强制刷新的最小间隔（秒）

$cacheFile = __DIR__ . '/../data/world.json';

function world_out($arr, $code = 200) {
    http_response_code($code);
    echo json_encode($arr, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

/** 读取远程数据：curl 优先，file_get_contents 兜底 */
function world_http_get($url) {
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, array(
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT        => 15,
            CURLOPT_SSL_VERIFYPEER => false,
            CURLOPT_SSL_VERIFYHOST => false,
            CURLOPT_USERAGENT      => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
            CURLOPT_HTTPHEADER     => array('Accept: application/json', 'Referer: ' . WORLD_HOME),
        ));
        $body = curl_exec($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($body !== false && $body !== '' && $code >= 200 && $code < 300) return $body;
        return null;
    }
    $ctx = stream_context_create(array(
        'http' => array(
            'timeout' => 15,
            'header'  => "User-Agent: Mozilla/5.0\r\nAccept: application/json\r\n",
        ),
        'ssl' => array('verify_peer' => false, 'verify_peer_name' => false),
    ));
    $body = @file_get_contents($url, false, $ctx);
    return ($body === false || $body === '') ? null : $body;
}

/** 校验并写入缓存，成功返回缓存数组，失败返回 null */
function world_save_cache($file, $data) {
    if (!is_array($data)) return null;
    if (!isset($data['players']) || !is_array($data['players'])) return null;
    if (!isset($data['matches']) || !is_array($data['matches'])) return null;
    $pack = array(
        'fetched_at' => time(),
        'source'     => WORLD_SOURCE,
        'data'       => $data,
    );
    $dir = dirname($file);
    if (!is_dir($dir)) @mkdir($dir, 0775, true);
    @file_put_contents($file, json_encode($pack, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), LOCK_EX);
    return $pack;
}

$force = !empty($_GET['refresh']);

/* 1. 读本地缓存 */
$cache = null;
if (is_file($cacheFile)) {
    $raw = @file_get_contents($cacheFile);
    if ($raw) {
        $j = json_decode($raw, true);
        if (is_array($j) && isset($j['data']) && is_array($j['data'])
            && isset($j['data']['players']) && isset($j['data']['matches'])) {
            $cache = $j;
        }
    }
}
/* 抓取一次并写缓存：成功返回缓存数组，失败返回 null（旧缓存不受影响） */
function world_pull($file) {
    $t0 = microtime(true);
    $body = world_http_get(WORLD_SOURCE);
    if ($body === null) {
        world_log('抓取失败：无法连接数据源');
        return null;
    }
    $j = json_decode($body, true);
    $pack = world_save_cache($file, $j);
    if (!$pack) {
        world_log('抓取失败：返回内容不是有效的赛程数据');
        return null;
    }
    $n = count($pack['data']['matches']);
    $p = count($pack['data']['players']);
    world_log(sprintf('抓取成功：%d 场 / %d 位选手（%.1fs）', $n, $p, microtime(true) - $t0));
    return $pack;
}

/** 记录最近 200 条抓取日志到 data/world_pull.log，便于宝塔计划任务排查 */
function world_log($line) {
    $f = __DIR__ . '/../data/world_pull.log';
    $old = is_file($f) ? @file($f, FILE_IGNORE_NEW_LINES) : array();
    if (!is_array($old)) $old = array();
    $old[] = date('Y-m-d H:i:s') . ' | ' . $line;
    if (count($old) > 200) $old = array_slice($old, -200);
    @file_put_contents($f, implode("\n", $old) . "\n", LOCK_EX);
}

/* 命令行模式：php api/world.php  —— 供宝塔 / crontab 计划任务定时调用（不输出 HTTP 头） */
if (PHP_SAPI === 'cli') {
    $pack = world_pull($cacheFile);
    if (!$pack) {
        echo date('Y-m-d H:i:s') . " | 抓取失败（已保留旧缓存，详见 data/world_pull.log）\n";
        exit(1);
    }
    echo date('Y-m-d H:i:s') . ' | 抓取成功：' . count($pack['data']['matches']) . ' 场 / ' .
         count($pack['data']['players']) . " 位选手\n";
    exit(0);
}

/* HTTP 模式 */
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if (!empty($_SERVER['REQUEST_METHOD']) && $_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$age = $cache ? max(0, time() - (int)$cache['fetched_at']) : null;

/* 2. 判断是否需要重新抓取 */
$need = ($cache === null) || ($age === null) || ($age > WORLD_TTL);
if ($force && $cache !== null && $age !== null && $age < WORLD_MIN) $need = false;

/* 3. 抓取并更新缓存（失败时保留旧缓存） */
if ($need) {
    $pack = world_pull($cacheFile);
    if ($pack) { $cache = $pack; $age = 0; }
}

/* 4. 输出 */
if ($cache === null) {
    world_out(array(
        'ok'    => false,
        'error' => '暂时无法获取世界冠军赛战况数据，请稍后重试',
        'home'  => WORLD_HOME,
    ), 502);
}

world_out(array(
    'ok'         => true,
    'data'       => $cache['data'],
    'fetched_at' => (int)$cache['fetched_at'],
    'age'        => (int)$age,
    'stale'      => ($age !== null && $age > WORLD_TTL),
    'source'     => WORLD_SOURCE,
    'home'       => WORLD_HOME,
));
