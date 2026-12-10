<?php
/**
 * 炉石评分网站 —— 社区额外加分投票 API
 *
 *   GET  /api/vote.php                       → {"ok":true,"votes":{"<cardId>":N,...},"mine":["<cardId>",...]}
 *   POST /api/vote.php   body {"id":"<cardId>"} → {"ok":true,"score":N}   （每人每卡限 +1 分）
 *
 * 规则：
 *   - 游客可给自己"心目中最好用的随从" +1 分（社区额外加分），每人每卡最多 +1
 *   - 匿名身份：cookie 存 32 位随机 ID；服务端在 votes.json 里记录每位投票者 ID，
 *     仅清除浏览器 cookie 才能换身份重复投票
 *   - 存储：website/data/votes.json（由服务器自动生成，更新站点时切勿覆盖该文件）
 *   - 与 api/cards.php 同模式部署（宝塔 + PHP），data/ 目录需可写权限（755 即可）
 */
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') { http_response_code(204); exit; }

$dataDir = __DIR__ . '/../data';
$voteFile = $dataDir . '/votes.json';

function respond($arr) {
    echo json_encode($arr, JSON_UNESCAPED_UNICODE);
    exit;
}

/** 匿名身份：cookie 里的 32 位 hex ID，没有则生成并下发 */
function voter_id() {
    $key = 'hs_voter';
    if (isset($_COOKIE[$key]) && preg_match('/^[a-f0-9]{32}$/', $_COOKIE[$key])) {
        return $_COOKIE[$key];
    }
    $id = md5(uniqid('', true) . mt_rand() . microtime(true));
    // 不启用 secure 属性：宝塔常见 http 直连 / 反代场景下 secure cookie 可能不被发送，
    // 会导致每次请求都生成新身份、失去防重复投票效果
    setcookie($key, $id, time() + 86400 * 365, '/', '', false, true);
    return $id;
}

/** 校验卡牌 id 是否存在于评分数据中（防乱投不存在的卡） */
function card_exists($id, $dir) {
    if ($id === '' || strlen($id) > 64) return false;
    $files = glob($dir . '/ranked_*.json');
    if (!$files) return false;
    foreach ($files as $f) {
        $arr = json_decode(file_get_contents($f), true);
        if (!is_array($arr)) continue;
        foreach ($arr as $c) {
            if (isset($c['id']) && (string)$c['id'] === $id) return true;
        }
    }
    return false;
}

$method = $_SERVER['REQUEST_METHOD'];

/* ---------------- GET：读取全部投票与"我"投过的卡 ---------------- */
if ($method === 'GET') {
    $data = is_file($voteFile) ? json_decode(file_get_contents($voteFile), true) : null;
    if (!is_array($data) || !isset($data['votes'])) $data = ['votes' => []];
    $vid = voter_id();
    // 用 stdClass 保证 json_encode 输出 {} 而非 []（前端按"卡牌id => 分数"对象使用）
    $votes = new stdClass();
    $mine = [];
    foreach ($data['votes'] as $cid => $rec) {
        if (!is_array($rec)) continue;
        $votes->{(string)$cid} = (int)($rec['score'] ?? 0);
        if (is_array($rec['voters'] ?? null) && in_array($vid, $rec['voters'], true)) {
            $mine[] = (string)$cid;
        }
    }
    respond(['ok' => true, 'votes' => $votes, 'mine' => $mine]);
}

/* ---------------- POST：投一票（+1 分） ---------------- */
if ($method === 'POST') {
    $body = json_decode(file_get_contents('php://input'), true);
    $id = is_string($body['id'] ?? null) ? trim($body['id']) : '';
    if ($id === '' || strlen($id) > 64 || !preg_match('/^[\w\-\.]+$/', $id)) {
        respond(['ok' => false, 'message' => '卡牌参数不合法']);
    }
    if (!card_exists($id, $dataDir)) {
        respond(['ok' => false, 'message' => '找不到这张卡']);
    }
    $vid = voter_id();

    // 加锁读-改-写，避免并发丢票
    if (!is_dir($dataDir)) @mkdir($dataDir, 0755, true);
    $fp = fopen($voteFile, 'c+');
    if (!$fp) respond(['ok' => false, 'message' => '无法写入投票数据，请检查 data/ 目录写权限']);

    $score = 0;
    $already = false;
    if (flock($fp, LOCK_EX)) {
        $raw = stream_get_contents($fp);
        $data = json_decode($raw, true);
        if (!is_array($data) || !isset($data['votes'])) $data = ['votes' => []];
        if (!isset($data['votes'][$id])) $data['votes'][$id] = ['score' => 0, 'voters' => []];
        $rec = &$data['votes'][$id];
        if (!is_array($rec['voters'])) $rec['voters'] = [];
        if (in_array($vid, $rec['voters'], true)) {
            $already = true;
        } else {
            $rec['voters'][] = $vid;
            $rec['score'] = count($rec['voters']);
        }
        $score = (int)$rec['score'];
        ftruncate($fp, 0);
        rewind($fp);
        fwrite($fp, json_encode($data, JSON_UNESCAPED_UNICODE));
        flock($fp, LOCK_UN);
    }
    fclose($fp);

    if ($already) {
        respond(['ok' => false, 'message' => '你已经为这张卡加过 1 分了']);
    }
    respond(['ok' => true, 'score' => $score]);
}

http_response_code(405);
respond(['ok' => false, 'message' => '方法不允许']);
