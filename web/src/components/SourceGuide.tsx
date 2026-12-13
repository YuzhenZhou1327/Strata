const example = `rate_limit:
  search_interval_sec: 2
  detail_interval_sec: 4
  detail_cap_per_run: 100
liepin:
  enabled: true
  cities: ["020"]  # 上海；北京 010、深圳 050090
  page_size: 40
  max_pages_per_keyword: 3`

export function SourceGuide() {
  return (
    <details className="rounded-lg border bg-muted/30 p-3 text-xs">
      <summary className="flex cursor-pointer items-center justify-between text-sm font-medium"><span>岗位来源</span><span className="text-xs font-normal text-primary">查看维护指南</span></summary>
      <div className="mt-3 space-y-4 leading-relaxed text-muted-foreground">
        <p>公开版仅从猎聘获取岗位。自行部署后，你可以通过本地配置控制是否启用、搜索城市和请求规模。配置不包含账号、Cookie 或密钥。</p>
        <section><h4 className="font-medium text-foreground">1. 找到文件</h4><p className="mt-1">在项目根目录将 <code>collector/config.yaml</code> 复制为 <code>collector/config.local.yaml</code>。已有本地文件时直接编辑，避免覆盖。无需修改 GitHub 上的默认文件，也无需重新构建镜像。</p></section>
        <section><h4 className="font-medium text-foreground">2. 调整猎聘</h4><p className="mt-1"><code>enabled</code> 控制是否启用；<code>cities</code> 的城市码决定实际搜索范围，<code>max_pages_per_keyword</code> 控制每个关键词的页数，<code>detail_cap_per_run</code> 限制单次详情请求数。推荐设置中的「目标职能」提供搜索关键词；「目标城市」参与匹配，岗位流顶部城市筛选只影响当前展示。</p></section>
        <pre className="overflow-x-auto rounded-md bg-background p-3 text-[11px] text-foreground"><code>{example}</code></pre>
        <section><h4 className="font-medium text-foreground">3. 验证修改</h4><p className="mt-1">保存后点击岗位流的「获取最新岗位」。重复岗位会计入跳过，不符合偏好的岗位会计入过滤；请求失败、部分完成和无匹配会分开显示。停用来源只影响后续采集，历史岗位及反馈会保留。</p></section>
        <section><h4 className="font-medium text-foreground">4. 运行边界</h4><p className="mt-1">打开页面、刷新和保存偏好都不会自动采集。请控制请求频率并遵守来源网站规则；触发临时限流后本次会提前停止，不会尝试绕过。公开版不支持企业招聘官网或任意网址解析。</p></section>
      </div>
    </details>
  )
}
