-- 组织门店数和员工数不再属于套餐权益。清理当前租户权益中的废弃字段。
-- 保留已签约订单、订阅购买快照与历史商品版本的原始记账证据，读取时仅提取有效权益。
SELECT set_config('app.is_platform_admin', 'true', true);
UPDATE tenants
SET entitlements_snapshot = entitlements_snapshot - 'maxStores' - 'maxSubAccounts'
WHERE entitlements_snapshot ?| ARRAY['maxStores', 'maxSubAccounts'];

-- 当前商品配置只保留仍有效的权益，历史商品版本保留原始快照。
UPDATE catalog_skus
SET payload = payload - 'maxStores' - 'maxSubAccounts'
WHERE payload ?| ARRAY['maxStores', 'maxSubAccounts'];
