const example = `liepin:
  enabled: true
  cities: ["020"]  # 上海；北京 010、深圳 050090
  page_size: 40
  max_pages_per_keyword: 3
official:
  enabled: true
  companies:
    - name: "The Trade Desk"
      career_url: "https://job-boards.greenhouse.io/thetradedesk"
      enabled: true
      priority: watch`

export function SourceGuide() {
  return (
    <details className="rounded-lg border bg-muted/30 p-3 text-xs">
      <summary className="flex cursor-pointer items-center justify-between text-sm font-medium"><span>岗位来源</span><span className="text-xs font-normal text-primary">查看维护指南</span></summary>
      <div className="mt-3 space-y-4 leading-relaxed text-muted-foreground">
        <p>岗位来自猎聘和企业招聘官网。自行部署后，你可以编辑本地配置，添加关注的公司、更换招聘网址或停用来源。部分官网需要专门适配，填写网址后不一定能获取岗位。</p>
        <section><h4 className="font-medium text-foreground">1. 找到文件</h4><p className="mt-1">在项目根目录将 <code>collector/config.yaml</code> 复制为 <code>collector/config.local.yaml</code>。已有本地文件时直接编辑，避免覆盖。无需修改 GitHub 上的默认文件，也无需重新构建镜像。</p></section>
        <section><h4 className="font-medium text-foreground">2. 调整猎聘</h4><p className="mt-1"><code>enabled</code> 控制是否启用；<code>cities</code> 的城市码决定实际搜索范围，<code>max_pages_per_keyword</code> 控制每个关键词的页数。推荐设置中的「目标职能」提供搜索关键词；「目标城市」参与匹配，岗位流顶部城市筛选只影响当前展示。</p></section>
        <section><h4 className="font-medium text-foreground">3. 增删企业</h4><p className="mt-1">在 <code>official.companies</code> 下复制一条记录，填写公司名和公开招聘列表页网址，优先使用 jobs、careers 或社招列表页。可修改网址、用 <code>enabled: false</code> 暂停，或删除整条记录。停用和删除只影响后续采集，历史岗位及反馈会保留。</p></section>
        <pre className="overflow-x-auto rounded-md bg-background p-3 text-[11px] text-foreground"><code>{example}</code></pre>
        <section><h4 className="font-medium text-foreground">4. 验证修改</h4><p className="mt-1">保存后点击岗位流的「获取最新岗位」，查看各来源结果。重复岗位会计入跳过，不符合偏好的岗位会计入过滤；请求失败和未解析到岗位会分开显示。未解析到岗位不代表公司没有招聘。</p></section>
        <section><h4 className="font-medium text-foreground">5. 能力边界</h4><p className="mt-1"><code>collector/src/sources/official.py</code> 按域名匹配 <code>ADAPTERS</code>，未匹配时尝试静态链接抽取。部分适配器使用固定接口，单改网址路径未必有效。动态页面和全新招聘平台可能需要新增解析函数、注册域名，并在 <code>collector/tests/</code> 补充样例测试。本期不自动解析任意网址。</p></section>
      </div>
    </details>
  )
}
