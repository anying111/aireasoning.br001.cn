<?php
/**
 * 微信网页授权配置（公开仓库占位版）
 *
 * 公开仓库不要提交真实 AppID / AppSecret。
 * 本地部署时请设置同名环境变量，或从 _private/config/wx_config.php 恢复（该文件已被 Git 忽略）。
 *
 * @return array
 */
return [
    'enable'      => filter_var(getenv('WX_ENABLE') ?: 'false', FILTER_VALIDATE_BOOLEAN),
    'appid'       => getenv('WX_APPID') ?: '',
    'secret'      => getenv('WX_SECRET') ?: '',
    'scope'       => 'snsapi_userinfo',
    'proxy'       => getenv('WX_PROXY') ?: '',
    'wechat_only' => true,
    'scheme'      => getenv('WX_SCHEME') ?: '',
    'debug'       => false,
];
