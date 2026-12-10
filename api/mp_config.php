<?php
/**
 * 小程序接入配置（公开仓库占位版）
 *
 * 公开仓库不要提交真实 AppID / AppSecret / JWT 密钥。
 * 本地部署时请设置同名环境变量，或从 _private/config/mp_config.php 恢复（该文件已被 Git 忽略）。
 *
 * @return array
 */
return [
    'enable'        => filter_var(getenv('MP_ENABLE') ?: 'false', FILTER_VALIDATE_BOOLEAN),
    'mp_appid'      => getenv('MP_APPID') ?: '',
    'mp_secret'     => getenv('MP_SECRET') ?: '',
    'jwt_secret'    => getenv('MP_JWT_SECRET') ?: '',
    'jwt_ttl'       => (int)(getenv('MP_JWT_TTL') ?: 7200),
    'internal_base' => getenv('MP_INTERNAL_BASE') ?: '',
    'proxy_allow'   => [
        'api/tournament.php',
        'api/team.php',
        'api/hall.php',
        'api/visit.php',
    ],
    'gateway_key'   => getenv('MP_GATEWAY_KEY') ?: '',
    'debug'         => false,
];
