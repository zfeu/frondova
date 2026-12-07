/**
 * 明确禁止进入 stable 的版本集合。
 *
 * 发布后的二进制不可变；带稳定通道缺陷的版本在这里登记，让自动提升与手动提升
 * 都跳过。具体理由见 `stable-hold.mjs` 的注释。
 */
export const STABLE_HOLD: ReadonlySet<string>
