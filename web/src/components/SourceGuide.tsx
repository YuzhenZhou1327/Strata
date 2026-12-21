const example = `rate_limit:
  search_interval_sec: 2
  detail_interval_sec: 4
  detail_cap_per_run: 100   # 猎聘单轮详情上限
liepin:
  enabled: true
  cities: ["020"]  # 上海；北京 010、深圳 050090
  page_size: 40
  max_pages_per_keyword: 3
boss:
  enabled: true
  browser: auto   # auto / edge / chrome
  cities: ["上海"]  # 中文城市名或 9 位城市码；偏好无可用城市时兜底
  max_pages_per_keyword: 3
  detail_cap_per_run: 15
  cdp_port: 9222   # 默认 9222；桌面/API 模式请用环境变量 STRATA_BOSS_CDP_PORT 同时调整采集与登录窗口`

export function SourceGuide() {
  return (
    <details className="rounded-lg border bg-muted/30 p-3 text-xs">
      <summary className="flex cursor-pointer items-center justify-between text-sm font-medium"><span>岗位来源</span><span className="text-xs font-normal text-primary">查看维护指南</span></summary>
      <div className="mt-3 space-y-4 leading-relaxed text-muted-foreground">
        <p>Strata 支持从猎聘与 BOSS 直聘两个来源获取岗位；公开 Demo 仅模拟采集，不会访问招聘网站。自行部署后，你可以通过本地配置控制各来源是否启用、搜索城市和请求规模。配置不包含账号、Cookie 或密钥；BOSS 直聘的登录态单独保存在专用浏览器 profile 中。</p>
        <section><h4 className="font-medium text-foreground">1. 找到文件</h4><p className="mt-1">在项目根目录将 <code>collector/config.yaml</code> 复制为 <code>collector/config.local.yaml</code>。已有本地文件时直接编辑，避免覆盖。无需修改 GitHub 上的默认文件，也无需重新构建镜像。</p></section>
        <section><h4 className="font-medium text-foreground">2. 调整猎聘</h4><p className="mt-1"><code>liepin.enabled</code> 控制是否启用；<code>liepin.cities</code> 的猎聘城市码决定实际搜索范围，<code>max_pages_per_keyword</code> 控制每个关键词的页数，<code>rate_limit.detail_cap_per_run</code> 限制猎聘单轮详情请求数。推荐设置中的「目标职能」提供搜索关键词；「目标城市」参与匹配，岗位流顶部城市筛选只影响当前展示。</p></section>
        <section><h4 className="font-medium text-foreground">3. 调整 BOSS 直聘</h4><p className="mt-1"><code>boss.enabled</code> 控制是否启用；<code>boss.browser</code> 可选 <code>auto</code>（自动探测）、<code>edge</code> 或 <code>chrome</code>，需要本机安装 Microsoft Edge 或 Google Chrome；<code>boss.cities</code> 填中文城市名或 9 位城市码，只在推荐设置里没有 BOSS 可用城市时兜底；<code>max_pages_per_keyword</code>（1–10）与 <code>detail_cap_per_run</code>（1–200）分别控制每词页数和单轮详情配额；<code>cdp_port</code> 是专用窗口的本地调试端口（默认 9222），被占用时可用环境变量 <code>STRATA_BOSS_CDP_PORT</code> 统一调整（采集与登录窗口同时生效；桌面/API 模式经环境变量生效，改动后需重启采集服务与应用）。</p><p className="mt-1">首次使用请到 设置 → 数据管理 → 岗位采集 → BOSS 直聘 点「打开 BOSS 登录窗口」，在弹出的专用浏览器窗口里登录 BOSS 直聘（最长等待约 4 分半钟）。登录窗口使用独立专用 profile，不会启动、操作或关闭你的日常浏览器窗口；登录一次后持久复用。仅当日常浏览器未运行（运行中或无法确认则跳过）且专用 profile 尚无 BOSS 登录态时，首次会尝试读取其 Cookies 库与 Local State，只保留 BOSS 相关域名（zhipin.com / zhipin.cn / weizhipin.com / bosszhipin.com 及子域）的 Cookie 写入专用 profile；不会复制其他站点 Cookie、密码、历史或书签，也不会关闭任何浏览器进程。</p></section>
        <pre className="overflow-x-auto rounded-md bg-background p-3 text-[11px] text-foreground"><code>{example}</code></pre>
        <section><h4 className="font-medium text-foreground">4. 验证修改</h4><p className="mt-1">保存后点击岗位流的「获取最新岗位」。重复岗位会计入跳过，不符合偏好的岗位会计入过滤；请求失败、部分完成、需要登录和无匹配会分开显示。停用来源只影响后续采集，历史岗位及反馈会保留。</p></section>
        <section><h4 className="font-medium text-foreground">5. 运行边界与已知限制</h4><p className="mt-1">打开页面、刷新和保存偏好都不会自动采集。请控制请求频率并遵守来源网站规则；触发临时限流后本次会提前停止，不会尝试绕过。BOSS 直聘通过本机浏览器访问真实页面，页面节奏比猎聘慢，受上游限速与配额约束，单轮耗时可能更长；遇到安全验证/验证码时需要你在专用窗口里完成，Strata 不会绕过风控；BOSS 搜索接口不提供发布时间等字段，相关岗位的发布时间可能缺失；页面改版也可能导致采集失败——遇到时可稍后重试、在设置里停用 BOSS 来源，或更新采集器。公开版不支持企业招聘官网或任意网址解析。</p></section>
      </div>
    </details>
  )
}
