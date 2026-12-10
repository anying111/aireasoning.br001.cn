<?php
/**
 * 一次性数据修正（用完即删）：分组双败「小组败者组决赛」BO1 → BO3
 *
 * 背景：引擎规则更新前生成的分组双败对阵，计划与行里小组败者组决赛被标为 BO1。
 * 本脚本只修正 data/events 目录下各赛事 matches.json 中
 * 败者组决赛相关场次的 bo 字段，
 * 不改动任何比分 / 报名 / 选手等其他数据。
 *
 * 用法：部署到服务器后，浏览器访问一次本文件（如 https://你的域名/api/fix_bo3.php），
 * 看到 "ok": true 即生效，然后立即删除本文件。
 */

$base = __DIR__ . '/../data/events';
if (!is_dir($base)) {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['ok' => false, 'error' => 'data/events 目录不存在'], JSON_UNESCAPED_UNICODE);
    exit;
}

$out = [];
foreach (glob($base . '/*/matches.json') as $f) {
    $m = json_decode(file_get_contents($f), true);
    if (!is_array($m) || (($m['meta']['format'] ?? '') !== 'grouped')) continue;

    $secs = [];
    foreach (($m['meta']['sections'] ?? []) as $s) $secs[$s['id']] = $s;

    /* 每个小组赛区的败者组最后一列 = 败者组决赛 */
    $lastL = [];
    foreach (($m['meta']['phases'] ?? []) as $p) {
        $sid = $p['sec'] ?? '';
        if (isset($secs[$sid]) && ($secs[$sid]['kind'] ?? '') === 'group' && ($p['pool'] ?? '') === 'L') {
            $lastL[$sid] = max($lastL[$sid] ?? 0, (int)$p['pr']);
        }
    }

    $n1 = 0;
    foreach (($m['meta']['phases'] ?? []) as &$p) {
        if (($p['pool'] ?? '') === 'L' && isset($lastL[$p['sec']])
            && (int)$p['pr'] === $lastL[$p['sec']] && (int)($p['bo'] ?? 0) !== 3) {
            $p['bo'] = 3;
            $n1++;
        }
    }
    unset($p);

    $n2 = 0;
    foreach (($m['list'] ?? []) as &$r) {
        if (($r['pool'] ?? '') === 'L' && isset($lastL[$r['sec']])
            && (int)($r['pr'] ?? 0) === $lastL[$r['sec']] && (int)($r['bo'] ?? 0) !== 3) {
            $r['bo'] = 3;
            $n2++;
        }
    }
    unset($r);

    if ($n1 || $n2) {
        $bytes = file_put_contents($f, json_encode($m, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX);
        $write = ($bytes !== false && $bytes > 0) ? 'written=' . $bytes . 'B' : 'WRITE_FAILED(检查文件写权限)';
    } else {
        $write = 'no-change';
    }
    $out[] = basename(dirname($f)) . ': phases=' . $n1 . ' rows=' . $n2 . ' ' . $write
        . ' (file=' . realpath($f) . ', mtime=' . date('m-d H:i:s', (int)@filemtime($f)) . ')';
}

header('Content-Type: application/json; charset=utf-8');
echo json_encode(['ok' => true, 'result' => $out], JSON_UNESCAPED_UNICODE);
