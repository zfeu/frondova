/**
 * 元多叶品牌插件的 Host 半边。纯展示插件，浏览器半边经 package.json `dsh.client`
 * 声明由 client-modules 发现；空的 apply 让该包成为合法的 Loader 行。
 */

/** Host 侧无行为。 */
export function apply(): void {}
