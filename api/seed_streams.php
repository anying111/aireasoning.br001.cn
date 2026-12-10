<?php
/**
 * 一次性脚本（用完即删）：为驴滚滚杯预置两个已审核的直播间。
 * 用法：部署后浏览器访问一次本文件，看到 "ok": true 即生效，然后删除本文件。
 * 幂等：重复访问会跳过已存在的链接。
 */

$slug = 'lvgungun-cup-1';
$dir = __DIR__ . '/../data/events/' . $slug;
header('Content-Type: application/json; charset=utf-8');
if (!is_dir($dir)) {
    echo json_encode(['ok' => false, 'error' => '赛事目录不存在：' . $slug], JSON_UNESCAPED_UNICODE);
    exit;
}

$file = $dir . '/streams.json';
$d = is_file($file) ? json_decode((string)file_get_contents($file), true) : null;
if (!is_array($d) || !isset($d['list']) || !is_array($d['list'])) $d = ['seq' => 0, 'list' => []];
$d['seq'] = (int)($d['seq'] ?? 0);

$seed = [
    ['name' => '有点紧（主直播间）', 'url' => 'https://live.bilibili.com/23211979', 'platform' => 'bilibili'],
    ['name' => '一曲长歌（转播直播间）', 'url' => 'https://live.bilibili.com/1735940401', 'platform' => 'bilibili'],
];

$added = 0;
foreach ($seed as $s) {
    $exists = false;
    foreach ($d['list'] as $x) {
        if (strcasecmp((string)($x['url'] ?? ''), $s['url']) === 0) { $exists = true; break; }
    }
    if ($exists) continue;
    $d['seq'] = (int)$d['seq'] + 1;
    $d['list'][] = [
        'id' => (int)$d['seq'],
        'name' => $s['name'],
        'url' => $s['url'],
        'platform' => $s['platform'],
        'status' => 'approved',
        'time' => date('Y-m-d H:i:s'),
    ];
    $added++;
}

if ($added) {
    file_put_contents($file, json_encode($d, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX);
}
echo json_encode(['ok' => true, 'added' => $added, 'total' => count($d['list'])], JSON_UNESCAPED_UNICODE);
