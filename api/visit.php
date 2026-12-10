<?php
/**
 * 炉石卡牌站 —— 网站访问量统计 API
 *
 *   GET  /api/visit.php        → 读取统计（不计数）
 *   POST /api/visit.php        → 记录一次访问，并返回最新统计（主页加载时调用一次即可）
 *
 * 统计口径：
 *   - PV（页面浏览量）：站点每个页面加载时 +1（由 js/visits.js 全站上报）；
 *     同一访客对"同一个页面"在 $DEDUPE_SEC 秒内的重复触发不重复计数（防双触发 / 连点刷新），
 *     不同页面之间的正常翻页照常计数，不受影响。
 *   - UV（独立访客）：匿名 cookie 存 32 位随机 ID，按"天"去重；累计按访客首次出现去重。
 *   - 返回最近 14 天（含今日）的 {date,label,pv,uv} 序列，供首页画趋势图。
 *
 * 存储：website/data/visits.json（由服务器自动生成/累积，更新站点时切勿覆盖该文件；
 *       想清零统计数据直接删除该文件即可，下次访问会自动重建）
 * 部署：与 api/vote.php 同模式（宝塔 + PHP），data/ 目录需可写（755 即可）。
 */
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
header('Cache-Control: no-store');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

date_default_timezone_set('Asia/Shanghai');

$dataDir = __DIR__ . '/../data';
$visitFile = $dataDir . '/visits.json';

/** 防抖窗口（秒）：同一访客对"同一页面"在此窗口内的重复触发不重复累加 PV（跨页面翻页不受影响） */
const DEDUPE_SEC = 3;
/** 返回趋势的天数 */
const TREND_DAYS = 14;

function respond($arr, $code = 200) {
    http_response_code($code);
    echo json_encode($arr, JSON_UNESCAPED_UNICODE);
    exit;
}

/** 匿名访客 cookie（32 位 hex ID），没有则生成并下发 */
function visitor_id() {
    $key = 'hs_visitor';
    if (isset($_COOKIE[$key]) && preg_match('/^[a-f0-9]{32}$/', $_COOKIE[$key])) {
        return $_COOKIE[$key];
    }
    $id = md5(uniqid('', true) . mt_rand() . microtime(true));
    // 不启用 secure：宝塔常见 http 直连 / 反代场景下 secure cookie 可能不被发送
    setcookie($key, $id, time() + 86400 * 365, '/', '', false, true);
    return $id;
}

/** 读取 visits.json，缺字段时补齐默认结构 */
function load_data($file) {
    $data = is_file($file) ? json_decode(file_get_contents($file), true) : null;
    if (!is_array($data)) $data = [];
    if (!isset($data['total_pv'])) $data['total_pv'] = 0;
    if (!isset($data['total_uv'])) $data['total_uv'] = 0;
    if (!isset($data['days']) || !is_array($data['days'])) $data['days'] = [];
    if (!isset($data['seen']) || !is_array($data['seen'])) $data['seen'] = [];
    return $data;
}

/** 组装对外统计：累计/今日 + 最近 TREND_DAYS 天趋势（缺日期补 0） */
function build_stats($data) {
    $today = date('Y-m-d');
    $todayRow = isset($data['days'][$today]) ? $data['days'][$today] : [];
    $days = [];
    for ($i = TREND_DAYS - 1; $i >= 0; $i--) {
        $d = date('Y-m-d', strtotime('-' . $i . ' days'));
        $row = isset($data['days'][$d]) ? $data['days'][$d] : [];
        $days[] = [
            'date'  => $d,
            'label' => substr($d, 5), // MM-DD
            'pv'    => (int)($row['pv'] ?? 0),
            'uv'    => (int)($row['uv'] ?? 0),
        ];
    }
    return [
        'ok'       => true,
        'total_pv' => (int)$data['total_pv'],
        'total_uv' => (int)$data['total_uv'],
        'today_pv' => (int)($todayRow['pv'] ?? 0),
        'today_uv' => (int)($todayRow['uv'] ?? 0),
        'days'     => $days,
    ];
}

$method = $_SERVER['REQUEST_METHOD'];

/* ---------------- GET：仅读取统计 ---------------- */
if ($method === 'GET') {
    respond(build_stats(load_data($visitFile)));
}

/* ---------------- POST：记录一次访问并返回最新统计 ---------------- */
if ($method === 'POST') {
    if (!is_dir($dataDir)) @mkdir($dataDir, 0755, true);
    $fp = fopen($visitFile, 'c+');
    if (!$fp) respond(['ok' => false, 'message' => '无法写入统计文件，请检查 data/ 目录写权限'], 500);

    $result = null;
    if (flock($fp, LOCK_EX)) {
        $raw = stream_get_contents($fp);
        $data = json_decode($raw, true);
        if (!is_array($data)) $data = [];
        if (!isset($data['total_pv'])) $data['total_pv'] = 0;
        if (!isset($data['total_uv'])) $data['total_uv'] = 0;
        if (!isset($data['days']) || !is_array($data['days'])) $data['days'] = [];
        if (!isset($data['seen']) || !is_array($data['seen'])) $data['seen'] = [];

        $now   = time();
        $today = date('Y-m-d', $now);

        if (!isset($data['days'][$today]) || !is_array($data['days'][$today])) {
            $data['days'][$today] = ['pv' => 0, 'uv' => 0, 'visitors' => []];
        }
        if (!is_array($data['days'][$today]['visitors'] ?? null)) {
            $data['days'][$today]['visitors'] = [];
        }

        // 1) PV：按"页面"防抖计数——同一页面短时间内重复触发不计，跨页面正常翻页照常计数
        $curPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
        if (!is_string($curPath) || $curPath === '') $curPath = '/';
        if ($curPath === '/index.html') $curPath = '/'; // 首页路径归一化
        $lastPath = '';
        $lastTs = 0;
        $sig = isset($_COOKIE['hs_visit_last']) ? (string)$_COOKIE['hs_visit_last'] : '';
        if ($sig !== '' && strpos($sig, '|') !== false) {
            $parts = explode('|', $sig, 2);
            $lastPath = $parts[0];
            $lastTs = (int)$parts[1];
        }
        // 兼容旧版只记录时间戳的 cookie（无路径信息时仅按时间兜底防抖）
        if ($lastTs === 0 && isset($_COOKIE['hs_visit_ts'])) {
            $lastTs = (int)$_COOKIE['hs_visit_ts'];
            $lastPath = '';
        }
        if ($curPath !== $lastPath || ($now - $lastTs) >= DEDUPE_SEC) {
            $data['total_pv']++;
            $data['days'][$today]['pv']++;
            setcookie('hs_visit_last', $curPath . '|' . $now, time() + 86400 * 365, '/', '', false, true);
        }

        // 2) UV：当天去重；首次到访的访客计入累计
        $vid = visitor_id();
        if (!in_array($vid, $data['days'][$today]['visitors'], true)) {
            $data['days'][$today]['visitors'][] = $vid;
            $data['days'][$today]['uv'] = count($data['days'][$today]['visitors']);
            if (!isset($data['seen'][$vid])) {
                $data['seen'][$vid] = 1;
                $data['total_uv']++;
            }
        }

        // 3) 只保留最近一年的日记录，避免文件无限膨胀
        $cutoff = date('Y-m-d', $now - 86400 * 365);
        foreach (array_keys($data['days']) as $d) {
            if ($d < $cutoff) unset($data['days'][$d]);
        }

        ftruncate($fp, 0);
        rewind($fp);
        fwrite($fp, json_encode($data, JSON_UNESCAPED_UNICODE));
        fflush($fp);
        $result = build_stats($data);
        flock($fp, LOCK_UN);
    }
    fclose($fp);

    if ($result) respond($result);
    respond(['ok' => false, 'message' => '统计写入失败，请检查 data/ 目录写权限'], 500);
}

http_response_code(405);
respond(['ok' => false, 'message' => '方法不允许']);
