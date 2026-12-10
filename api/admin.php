<?php
/**
 * 炉石评分网站 —— 投票管理后台 API
 *
 * 作用（配合 admin.html 使用）：
 *   - 实时显示各卡牌得分（基础分 + 社区投票分 + 总得分）
 *   - 导出投票汇总 CSV，方便存档 / 离线统计
 *   - 一键把"社区投票分"合并进基础分，重新生成排名数据（ranked_*.json）
 *   - 合并前可先预览排名变化；合并会自动备份并清空投票，开启新一轮投票
 *
 * 接口：
 *   POST action=login    {"password":"..."}          登录（密码存于 data/admin.key）
 *   POST action=logout                               退出
 *   GET  action=stats                                 实时得分榜
 *   GET  action=export                                导出汇总 CSV
 *   POST action=preview                               预览合并后的排名变化（不写文件）
 *   POST action=merge                                 执行合并 + 重排 + 备份清空投票
 *   POST action=reset                                 仅清空投票（先备份）
 *
 * 安全说明：
 *   - 管理密码写在服务器 data/admin.key 文件（一行明文），部署后请手动创建。
 *     若该文件不存在，登录接口会返回提示，不会自动创建（避免打包泄露默认密码）。
 *   - 登录态存 PHP session，使用后请退出，勿在公共电脑保存。
 *   - data/ 目录需可写（宝塔面板设置 755 即可，与 votes.json 权限一致）。
 */
session_start();

header('Content-Type: application/json; charset=utf-8');

$dataDir = __DIR__ . '/../data';
$voteFile = $dataDir . '/votes.json';
$keyFile = $dataDir . '/admin.key';

function respond($arr, $code = 200) {
    http_response_code($code);
    echo json_encode($arr, JSON_UNESCAPED_UNICODE);
    exit;
}

function require_login() {
    if (empty($_SESSION['hs_admin'])) {
        respond(['ok' => false, 'message' => '未登录或登录已过期，请重新登录'], 401);
    }
}

/** 读取全部卡牌（ranked_*.json 合并） */
function load_cards($dir) {
    $cards = [];
    $files = glob($dir . '/ranked_*.json');
    if (!$files) return $cards;
    foreach ($files as $f) {
        $arr = json_decode(file_get_contents($f), true);
        if (is_array($arr)) {
            foreach ($arr as $c) {
                if (is_array($c) && isset($c['id'])) $cards[] = $c;
            }
        }
    }
    return $cards;
}

/** 读取投票数据：votes.json -> ['id' => ['score'=>int,'voters'=>[...]]] */
function load_votes($file) {
    $data = is_file($file) ? json_decode(file_get_contents($file), true) : null;
    if (!is_array($data) || !isset($data['votes'])) return [];
    $out = [];
    foreach ($data['votes'] as $cid => $rec) {
        if (!is_array($rec)) continue;
        $out[(string)$cid] = [
            'score' => (int)($rec['score'] ?? 0),
            'voters' => is_array($rec['voters'] ?? null) ? $rec['voters'] : [],
        ];
    }
    return $out;
}

/** 写 JSON 文件（加锁） */
function write_json($file, $arr) {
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

/** 组装得分榜：卡牌 + 投票分 + 最终分 */
function build_overview($dir, $voteFile) {
    $cards = load_cards($dir);
    $votes = load_votes($voteFile);
    $voterSet = [];
    $list = [];
    foreach ($cards as $c) {
        $id = (string)$c['id'];
        $vs = isset($votes[$id]) ? $votes[$id] : ['score' => 0, 'voters' => []];
        if ($vs['score'] > 0) {
            foreach ($vs['voters'] as $v) $voterSet[$v] = true;
        }
        $list[] = [
            'id' => $id,
            'name' => $c['name'],
            'cost' => (int)$c['cost'],
            'class' => $c['class'] ?? '',
            'race' => $c['race'] ?? '',
            'rarity' => $c['rarity'] ?? '',
            'totalScore' => (float)$c['totalScore'],
            'voteScore' => $vs['score'],
            'finalScore' => round((float)$c['totalScore'] + $vs['score'], 2),
            'voters' => $vs['score'] > 0 ? count($vs['voters']) : 0,
        ];
    }
    usort($list, function ($a, $b) {
        if ($b['finalScore'] != $a['finalScore']) return $b['finalScore'] <=> $a['finalScore'];
        return $a['name'] <=> $b['name'];
    });
    $voted = count(array_filter($list, function ($c) { return $c['voteScore'] > 0; }));
    $summary = [
        'total' => count($list),
        'votedCards' => $voted,
        'totalVotes' => array_sum(array_column($list, 'voteScore')),
        'voters' => count($voterSet),
    ];
    return ['summary' => $summary, 'cards' => $list];
}

/** 计算合并后的排序结果（用于 preview 与 merge） */
function merged_ranking($dir, $voteFile) {
    $cards = load_cards($dir);
    $votes = load_votes($voteFile);
    foreach ($cards as &$c) {
        $id = (string)$c['id'];
        $add = isset($votes[$id]) ? $votes[$id]['score'] : 0;
        $c['totalScore'] = round((float)$c['totalScore'] + $add, 2);
    }
    unset($c);
    usort($cards, function ($a, $b) {
        if ($b['totalScore'] != $a['totalScore']) return $b['totalScore'] <=> $a['totalScore'];
        return $a['name'] <=> $b['name'];
    });
    return $cards;
}

$method = $_SERVER['REQUEST_METHOD'];
$action = isset($_REQUEST['action']) ? $_REQUEST['action'] : '';

/* ---------------- 登录 ---------------- */
if ($action === 'login' && $method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    $pwd = is_string($body['password'] ?? null) ? $body['password'] : '';
    if (!is_file($keyFile)) {
        respond(['ok' => false, 'message' => '尚未设置管理密码：请先在服务器 ' . $keyFile . ' 文件中写入你的密码（一行文本）。设置后即可登录。']);
    }
    $key = trim((string)file_get_contents($keyFile));
    if ($key !== '' && hash_equals($key, $pwd)) {
        session_regenerate_id(true);
        $_SESSION['hs_admin'] = true;
        respond(['ok' => true]);
    }
    respond(['ok' => false, 'message' => '密码错误'], 401);
}

if ($action === 'logout' && $method === 'POST') {
    $_SESSION = [];
    session_destroy();
    respond(['ok' => true]);
}

/* 以下接口均需登录 */
require_login();

/* ---------------- 实时得分榜 ---------------- */
if ($action === 'stats' && $method === 'GET') {
    respond(['ok' => true] + build_overview($dataDir, $voteFile));
}

/* ---------------- 导出汇总 CSV ---------------- */
if ($action === 'export' && $method === 'GET') {
    $ov = build_overview($dataDir, $voteFile);
    $lines = [];
    $lines[] = '排名,名称,职业,费用,稀有度,基础分,社区加分,投票人数,总得分';
    foreach ($ov['cards'] as $i => $c) {
        $lines[] = implode(',', [
            $i + 1,
            '"' . str_replace('"', '""', $c['name']) . '"',
            '"' . str_replace('"', '""', $c['class']) . '"',
            $c['cost'],
            $c['rarity'],
            $c['totalScore'],
            $c['voteScore'],
            $c['voters'],
            $c['finalScore'],
        ]);
    }
    header('Content-Type: text/csv; charset=utf-8');
    header('Content-Disposition: attachment; filename="vote-summary-' . date('Ymd-His') . '.csv"');
    echo "\xEF\xBB\xBF" . implode("\r\n", $lines);
    exit;
}

/* ---------------- 预览合并后的排名变化 ---------------- */
if ($action === 'preview' && $method === 'POST') {
    $cur = build_overview($dataDir, $voteFile);
    $merged = merged_ranking($dataDir, $voteFile);
    $rankNow = [];
    foreach ($cur['cards'] as $i => $c) $rankNow[$c['id']] = $i + 1;
    $rankAfter = [];
    foreach ($merged as $i => $c) $rankAfter[(string)$c['id']] = $i + 1;

    $changes = [];
    foreach ($rankNow as $id => $r) {
        $after = isset($rankAfter[$id]) ? $rankAfter[$id] : $r;
        $delta = $after - $r;
        $card = null;
        foreach ($cur['cards'] as $c) { if ($c['id'] === $id) { $card = $c; break; } }
        if ($card && $card['voteScore'] > 0 && $delta !== 0) {
            $changes[] = [
                'id' => $id,
                'name' => $card['name'],
                'rankBefore' => $r,
                'rankAfter' => $after,
                'delta' => $delta,
                'voteScore' => $card['voteScore'],
            ];
        }
    }
    usort($changes, function ($a, $b) { return $a['delta'] <=> $b['delta']; });

    // 合并后 Top20
    $topAfter = array_slice($merged, 0, 20);
    respond([
        'ok' => true,
        'summary' => $cur['summary'],
        'topAfter' => array_map(function ($c) {
            return ['rank' => 0, 'name' => $c['name'], 'cost' => $c['cost'], 'totalScore' => $c['totalScore']];
        }, $topAfter),
        'changes' => array_slice($changes, 0, 50),
        'changedCount' => count($changes),
    ]);
}

/* ---------------- 执行合并：投票分并入基础分，重排并写回 ---------------- */
if ($action === 'merge' && $method === 'POST') {
    if (!is_writable($dataDir)) {
        respond(['ok' => false, 'message' => 'data/ 目录不可写，请在服务器上设置写权限（755）后重试']);
    }
    $votes = load_votes($voteFile);
    $votedCount = count($votes);
    if ($votedCount === 0) {
        respond(['ok' => false, 'message' => '当前没有任何投票记录，无需合并']);
    }

    // 1) 备份投票数据（留档）
    if (is_file($voteFile)) {
        copy($voteFile, $dataDir . '/votes-backup-' . date('Ymd-His') . '.json');
    }

    // 2) 合并并重排
    $merged = merged_ranking($dataDir, $voteFile);

    // 3) 按费用分组写回 ranked_3.json / ranked_4-10.json
    $f3 = [];
    $f4 = [];
    foreach ($merged as $c) {
        if ((int)$c['cost'] === 3) $f3[] = $c;
        else $f4[] = $c;
    }
    $ok3 = write_json($dataDir . '/ranked_3.json', $f3);
    $ok4 = write_json($dataDir . '/ranked_4-10.json', $f4);
    if (!$ok3 || !$ok4) {
        respond(['ok' => false, 'message' => '写入排名数据失败，请检查 data/ 目录写权限（投票数据已备份，未清空）']);
    }

    // 4) 清空投票，开启新一轮
    write_json($voteFile, ['votes' => new stdClass()]);

    respond([
        'ok' => true,
        'message' => '合并完成：已将 ' . $votedCount . ' 张卡牌的社区投票分并入基础分并重新排名。投票已备份（votes-backup-*.json）并清空，可开始新一轮投票。',
        'mergedCards' => $votedCount,
    ]);
}

/* ---------------- 仅清空投票 ---------------- */
if ($action === 'reset' && $method === 'POST') {
    if (is_file($voteFile)) {
        copy($voteFile, $dataDir . '/votes-backup-' . date('Ymd-His') . '.json');
    }
    write_json($voteFile, ['votes' => new stdClass()]);
    respond(['ok' => true, 'message' => '已清空全部投票（原数据已备份为 votes-backup-*.json）']);
}

respond(['ok' => false, 'message' => '未知操作']);
