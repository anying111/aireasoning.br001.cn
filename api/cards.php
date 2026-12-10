<?php
/**
 * 炉石评分网站 API（部署到宝塔后由 PHP 解析，模式同 wishes.php）
 *
 *   GET  /api/cards.php                  → 全部随从评分列表（按综合分降序）
 *   GET  /api/cards.php?cost=3           → 按费用筛选（3 / 4 / 4-10 等）
 *   GET  /api/cards.php?class=战士       → 按职业筛选
 *   GET  /api/cards.php?summary=1        → 费用段平均分汇总（3~10 费）
 *
 * 存储：website/data/ranked_*.json（由本地 score_cards.js 生成后上传，
 *       替换文件即完成数据更新，页面无需改动）
 */
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

$dataDir = __DIR__ . '/../data';

/** 读取所有 ranked_*.json 并合并为数组 */
function load_all_cards($dir) {
    $out = [];
    $files = glob($dir . '/ranked_*.json');
    if ($files) {
        foreach ($files as $f) {
            $arr = json_decode(file_get_contents($f), true);
            if (is_array($arr)) $out = array_merge($out, $arr);
        }
    }
    return $out;
}

/** 按费用分组计算平均分 */
function compute_summary($cards) {
    $groups = [];
    foreach ($cards as $c) {
        if (isset($c['cost'])) $groups[$c['cost']][] = $c;
    }
    ksort($groups);
    $rows = [];
    foreach ($groups as $cost => $list) {
        $n = count($list);
        $avg = function ($key) use ($list, $n) {
            $s = 0;
            foreach ($list as $c) $s += isset($c[$key]) ? (float)$c[$key] : 0;
            return round($s / $n, 2);
        };
        $maxCard = $list[0];
        foreach ($list as $c) {
            if ((float)$c['totalScore'] > (float)$maxCard['totalScore']) $maxCard = $c;
        }
        $rows[] = [
            'cost'     => (int)$cost,
            'n'        => $n,
            'stat'     => $avg('statScore'),
            'kw'       => $avg('keywordScore'),
            'neg'      => $avg('drawbackPenalty'),
            'total'    => $avg('totalScore'),
            'maxName'  => $maxCard['name'],
            'maxScore' => round((float)$maxCard['totalScore'], 1),
        ];
    }
    return $rows;
}

$cards = load_all_cards($dataDir);

/* ---------------- 缓存协商：数据没变就返回 304，避免每次重复下载 250KB+ ---------------- */
$mtime = 0;
foreach ((array)glob($dataDir . '/ranked_*.json') as $f) {
    $mtime = max($mtime, (int)@filemtime($f));
}
$etag = '"cards-' . $mtime . '-' . count($cards) . '"';
header('Cache-Control: public, max-age=3600');
header('ETag: ' . $etag);
if (!empty($_SERVER['HTTP_IF_NONE_MATCH']) && trim($_SERVER['HTTP_IF_NONE_MATCH']) === $etag) {
    http_response_code(304);
    exit;
}

/* ---------------- 费用段平均分汇总 ---------------- */
if (isset($_GET['summary']) && (int)$_GET['summary'] === 1) {
    echo json_encode(['ok' => true, 'list' => compute_summary($cards)], JSON_UNESCAPED_UNICODE);
    exit;
}

/* ---------------- 筛选 ---------------- */
if (isset($_GET['cost']) && $_GET['cost'] !== '') {
    $cost = (int)$_GET['cost'];
    $cards = array_values(array_filter($cards, function ($c) use ($cost) {
        return (int)$c['cost'] === $cost;
    }));
}

if (isset($_GET['class']) && $_GET['class'] !== '') {
    $cls = (string)$_GET['class'];
    $cards = array_values(array_filter($cards, function ($c) use ($cls) {
        return $c['class'] === $cls;
    }));
}

/* ---------------- 排序：综合分降序 ---------------- */
usort($cards, function ($a, $b) {
    if ($a['totalScore'] == $b['totalScore']) {
        return $a['stats'] - $b['stats'];
    }
    return $a['totalScore'] < $b['totalScore'] ? 1 : -1;
});

echo json_encode(['ok' => true, 'list' => $cards, 'total' => count($cards)], JSON_UNESCAPED_UNICODE);
