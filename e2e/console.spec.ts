import { test, expect, type Locator, type Page } from '@playwright/test'

async function pick(trigger: Locator, label: string) {
  await trigger.click()
  await trigger.page().getByRole('option', { name: label, exact: true }).click()
}

async function login(page: Page) {
  await page.goto('/')
  await page
    .getByRole('button', { name: '管理员登录', exact: true })
    .first()
    .click()
  await page.getByLabel('管理员令牌', { exact: true }).fill('e2e-admin')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '总览' })).toBeVisible()
}

async function navigate(page: Page, name: string, mobile: boolean) {
  if (mobile) await page.getByRole('button', { name: '打开侧边栏' }).click()
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name, exact: true })
    .click()
}

test('登录验证、刷新恢复与退出权限', async ({ page }) => {
  await page.goto('/')
  await page
    .getByRole('main')
    .getByRole('button', { name: '管理员登录', exact: true })
    .click()
  await page.getByLabel('管理员令牌', { exact: true }).fill('wrong-token')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
  await page.getByLabel('管理员令牌', { exact: true }).fill('e2e-admin')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('heading', { name: '总览' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: '总览' })).toBeVisible()
  await page.getByRole('button', { name: '退出登录' }).click()
  await page.goto('/channels')
  await expect(page.getByRole('heading', { name: '管理控制台' })).toBeVisible()
})

test('总览与权限选择不读取完整凭证，缺少频道范围的令牌不能保存', async ({
  page,
}) => {
  const paths: string[] = []
  page.on('request', (request) => paths.push(new URL(request.url()).pathname))
  await login(page)
  await expect(page.getByText('本地测试频道', { exact: true })).toBeVisible()
  await expect(page.getByText('本地测试令牌', { exact: true })).toBeVisible()
  expect(paths).not.toContain('/api/admin/token')
  expect(paths).not.toContain('/api/admin/channel')
  await page.goto('/tokens')
  await page
    .getByRole('button', { name: '编辑 本地测试令牌', exact: true })
    .click()
  await expect(
    page.getByRole('checkbox', { name: 'e2e-upstream' }),
  ).toBeChecked()
  expect(paths).not.toContain('/api/admin/channel')
  await page.getByRole('button', { name: 'JSON', exact: true }).click()
  await page.getByLabel('JSON 配置').fill('{"name":"invalid","total_quota":1}')
  await page.getByRole('button', { name: '保存令牌' }).click()
  await expect(
    page.getByText('配置字段类型错误', { exact: false }),
  ).toBeVisible()
  expect(paths).not.toContain('/api/admin/token')
  expect(paths).toContain('/api/admin/tokens/search')
  expect(
    paths.some((path) => path.startsWith('/api/admin/catalog/tokens/')),
  ).toBe(true)
  expect(paths.some((path) => path.includes('e2e-business'))).toBe(false)
  expect(paths).not.toContain('/api/admin/tokens')
})

test('主题持久化、系统变化和跨标签同步', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  await page.getByRole('button', { name: '切换深色主题' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  const other = await context.newPage()
  await other.goto('/')
  await other.getByRole('button', { name: '切换浅色主题' }).click()
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'dark')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.getByRole('button', { name: '切换浅色主题' })).toBeVisible()
  await other.close()
})

test('导航、深链接、搜索空态与响应式布局', async ({ page, isMobile }) => {
  await login(page)
  const sidebar = page.getByRole('complementary', { name: '侧边栏' })
  if (isMobile) {
    await expect(sidebar).toBeHidden()
  } else {
    await expect(sidebar).toBeVisible()
    const nav = await sidebar.boundingBox()
    const main = await page.getByRole('main').boundingBox()
    expect(nav!.x + nav!.width).toBeLessThanOrEqual(main!.x)
  }
  for (const [name, heading] of [
    ['用量明细', '用量明细'],
    ['频道管理', '频道管理'],
    ['令牌管理', '令牌管理'],
    ['定价管理', '定价管理'],
    ['数据库', '数据库管理'],
    ['API 测试', 'API 测试'],
  ]) {
    await navigate(page, name, isMobile)
    await expect
      .poll(() => page.evaluate(() => innerWidth))
      .toBe(page.viewportSize()!.width)
    await expect(
      page.getByRole('heading', { name: heading, exact: true }),
    ).toBeVisible()
    await expect
      .poll(() =>
        page.evaluate(() => {
          const main = document.querySelector('main')!
          return (
            document.documentElement.scrollWidth <= innerWidth &&
            main.scrollWidth <= main.clientWidth
          )
        }),
      )
      .toBe(true)
  }
  await page.goto('/channels')
  await page.getByLabel('搜索频道').fill('no-such-channel')
  await expect(
    page.getByText('未找到匹配的频道', { exact: false }),
  ).toBeVisible()
  await page.getByRole('button', { name: '清除搜索' }).click()
  await expect(page.getByText('本地测试频道', { exact: true })).toBeVisible()
  if (isMobile) {
    await page.getByRole('button', { name: '打开侧边栏' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
    await expect(page.getByRole('button', { name: '打开侧边栏' })).toBeFocused()
  }
})

test('频道和令牌创建、编辑、删除闭环', async ({
  page,
  isMobile,
  request,
}, testInfo) => {
  await login(page)
  const key = `crud-${testInfo.project.name}`
  await navigate(page, '频道管理', isMobile)
  await page.getByRole('button', { name: '添加频道', exact: true }).click()
  await page.getByLabel('频道标识', { exact: true }).fill(key)
  await page
    .getByLabel('频道名称', { exact: true })
    .fill(`E2E 新频道 ${testInfo.project.name}`)
  await pick(page.getByRole('combobox', { name: '频道类型' }), 'OpenAI')
  await page
    .getByLabel('API 端点', { exact: true })
    .fill('https://example.invalid')
  await page.getByLabel('API 密钥', { exact: true }).fill('test-key')
  await page.getByRole('button', { name: '添加支持模型', exact: true }).click()
  await page.getByLabel('支持模型', { exact: true }).fill('test-model')
  await page.getByLabel('区分对话和向量模型').check()
  await page.getByLabel('向量模型', { exact: true }).fill('test-*')
  await page.getByRole('button', { name: '保存频道' }).click()
  await page
    .getByRole('button', {
      name: `编辑 E2E 新频道 ${testInfo.project.name}`,
      exact: true,
    })
    .click()
  await expect(page.getByLabel('向量模型', { exact: true })).toHaveValue('test-*')
  await page
    .getByLabel('频道名称', { exact: true })
    .fill(`E2E 已编辑 ${testInfo.project.name}`)
  await page.getByRole('button', { name: '保存频道' }).click()
  await expect(
    page.getByText(`E2E 已编辑 ${testInfo.project.name}`, { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: `测试 E2E 已编辑 ${testInfo.project.name}`, exact: true }),
  ).toHaveAttribute('href', '/api-test?endpoint=%2Fv1%2Fembeddings&model=test-model')
  await navigate(page, '令牌管理', isMobile)
  await page.getByRole('button', { name: '添加令牌', exact: true }).click()
  await page
    .getByLabel('令牌名称', { exact: true })
    .fill(`E2E 新令牌 ${testInfo.project.name}`)
  await page.getByLabel('总额度', { exact: true }).fill('1000000')
  await page.getByLabel('每日额度', { exact: true }).fill('100000')
  await page.getByLabel('每月额度', { exact: true }).fill('500000')
  await page.getByRole('checkbox', { name: key, exact: true }).check()
  await page.getByRole('button', { name: '保存令牌' }).click()
  await expect
    .poll(async () => {
      const data = (
        await (
          await request.get('/api/admin/token', {
            headers: { 'x-admin-token': 'e2e-admin' },
          })
        ).json()
      ).data
      const row = data.find(
        (item: { value: string }) =>
          JSON.parse(item.value).name === `E2E 新令牌 ${testInfo.project.name}`,
      )
      return row ? JSON.parse(row.value) : null
    })
    .toMatchObject({
      total_quota: 1000000,
      daily_quota: 100000,
      monthly_quota: 500000,
      channel_keys: [key],
    })

  await page
    .getByRole('button', {
      name: `编辑 E2E 新令牌 ${testInfo.project.name}`,
      exact: true,
    })
    .click()
  await page
    .getByLabel('令牌名称', { exact: true })
    .fill(`E2E 已编辑令牌 ${testInfo.project.name}`)
  await page.getByRole('button', { name: '保存令牌' }).click()
  await page
    .getByRole('button', {
      name: `删除 E2E 已编辑令牌 ${testInfo.project.name}`,
      exact: true,
    })
    .click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: '删除' })
    .click()
  await expect(
    page.getByRole('button', {
      name: `编辑 E2E 已编辑令牌 ${testInfo.project.name}`,
      exact: true,
    }),
  ).toBeHidden()
  await navigate(page, '频道管理', isMobile)
  await page
    .getByRole('button', {
      name: `删除 E2E 已编辑 ${testInfo.project.name}`,
      exact: true,
    })
    .click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: '删除' })
    .click()
  await expect(
    page.getByRole('button', {
      name: `编辑 E2E 已编辑 ${testInfo.project.name}`,
      exact: true,
    }),
  ).toBeHidden()
})

test('定价编辑保存和数据库初始化', async ({ page, isMobile }) => {
  await login(page)
  await navigate(page, '定价管理', isMobile)
  await page.getByLabel('输入单价 1', { exact: true }).fill('1.5')
  await expect(page.getByLabel('试算费用 1', { exact: true })).toBeHidden()
  await page.getByRole('button', { name: '费用试算' }).click()
  await expect(page.getByLabel('试算费用 1', { exact: true })).toHaveText(
    '$0.0025',
  )
  await page.getByLabel('读取缓存', { exact: true }).fill('1000')
  await expect(page.getByLabel('试算费用 1', { exact: true })).toHaveText(
    '$0.004',
  )
  await page.getByRole('button', { name: '保存定价' }).click()
  await expect(page.getByText('定价配置已保存', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('输入单价 1', { exact: true })).toHaveValue(
    '1.5',
  )
  await navigate(page, '数据库', isMobile)
  await page.getByRole('button', { name: '初始化', exact: true }).click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: '初始化' })
    .click()
  await expect(
    page.getByText('数据库初始化成功', { exact: true }),
  ).toBeVisible()
})

test('访客选择端点后加载对应模板，格式化 JSON 保留内容', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /图像生成/ }).click()
  await page.getByRole('button', { name: 'cURL' }).click()
  await expect(page.locator('pre')).toContainText('/v1/images/generations')
  await expect(page.locator('pre')).toContainText('$API_KEY')
  await page.getByRole('link', { name: /图像生成/ }).click()
  const endpoint = page.getByRole('combobox', { name: '端点', exact: true })
  const body = page.getByLabel('请求体', { exact: true })
  await expect(endpoint).toHaveText('/v1/images/generations')
  expect(JSON.parse(await body.inputValue())).toHaveProperty('prompt')
  await body.fill('{"prompt":"draft"}')
  await pick(endpoint, '/v1/embeddings')
  await pick(endpoint, '/v1/images/generations')
  await expect(body).toHaveValue('{"prompt":"draft"}')
  await pick(endpoint, '/v1/embeddings')
  await expect(body).toHaveValue(/"input"/)
  await page.reload()
  await expect(endpoint).toHaveText('/v1/embeddings')
  await body.fill('{"input":"hello"}')
  await page.getByRole('button', { name: '格式化 JSON' }).click()
  await expect(body).toHaveValue(JSON.stringify({ input: 'hello' }, null, 2))
})

test('模型列表按令牌权限发出 GET 请求，切回对话保留草稿', async ({ page }) => {
  await page.goto('/api-test')
  await page.getByLabel('API 令牌', { exact: true }).fill('e2e-business')
  const endpoint = page.getByRole('combobox', { name: '端点', exact: true })
  const editor = page.locator('#test-body')
  await expect(editor).toHaveValue(/"model": "gpt-6-luna"/)
  await expect(editor).toHaveValue(/"max_completion_tokens"/)
  await pick(endpoint, '/v1/images/generations')
  await expect(editor).toHaveValue(/"model": "gpt-image-2.6-flare"/)
  await pick(endpoint, '/v1/chat/completions')
  await expect(editor).toHaveValue(/"model": "gpt-6-luna"/)
  await editor.fill('{"model":"draft"}')
  await pick(endpoint, '/v1/models')
  await expect(editor).toHaveCount(0)
  const sent = page.waitForRequest((req) => req.url().endsWith('/v1/models'))
  await page.getByRole('button', { name: '发送请求', exact: true }).click()
  const req = await sent
  expect(req.method()).toBe('GET')
  expect(req.postData()).toBeNull()
  await expect(page.locator('pre')).toContainText('e2e-chat')
  await pick(endpoint, '/v1/chat/completions')
  await expect(editor).toHaveValue('{"model":"draft"}')
})

test('浏览器到 Worker 的原生代理、流式响应和请求后计费', async ({
  page,
  request,
}) => {
  const headers = { 'x-admin-token': 'e2e-admin' }
  const before = (
    await (await request.get('/api/admin/token', { headers })).json()
  ).data.find((row: { key: string }) => row.key === 'e2e-business').usage
  await page.goto('/api-test')
  await page.getByLabel('API 令牌', { exact: true }).fill('e2e-business')
  await page.getByLabel('请求体', { exact: true }).fill(
    JSON.stringify({
      model: 'e2e-chat',
      messages: [{ role: 'user', content: 'test' }],
      native_field: 'unchanged',
    }),
  )
  await page.getByRole('button', { name: '发送请求', exact: true }).click()
  await expect(
    page.locator('pre').filter({ hasText: '本地代理测试成功' }),
  ).toContainText('unchanged')
  await expect
    .poll(
      async () =>
        (
          await (await request.get('/api/admin/token', { headers })).json()
        ).data.find((row: { key: string }) => row.key === 'e2e-business').usage,
    )
    .toBeGreaterThan(before)
  await page.getByLabel('请求体', { exact: true }).fill(
    JSON.stringify({
      model: 'e2e-chat',
      messages: [{ role: 'user', content: 'test' }],
      stream: true,
    }),
  )
  await page.getByRole('button', { name: '发送请求', exact: true }).click()
  await expect(
    page.locator('pre').filter({ hasText: '本地流式测试成功' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: '发送请求', exact: true }),
  ).toBeEnabled()
  await expect
    .poll(() => page.evaluate(() => innerWidth))
    .toBe(page.viewportSize()!.width)
})

test('JSON 编辑验证结构并保留模型映射删除结果', async ({
  page,
  request,
}, testInfo) => {
  await login(page)
  const headers = { 'x-admin-token': 'e2e-admin' }
  const key = `json-${testInfo.project.name}`
  const config = {
    name: key,
    type: 'openai',
    endpoint: 'https://example.invalid',
    api_key: 'test',
    supported_models: ['test'],
    deployment_mapper: { test: 'old-deployment' },
    priority: 3,
    weight: 7,
    model_pricing: { test: { input: 2, output: 3, cache_write: 4 } },
  }
  await request.post('/api/admin/channel/' + key, { headers, data: config })
  try {
    await page.goto('/channels')
    await page.getByRole('button', { name: '编辑 ' + key, exact: true }).click()
    await page.getByRole('button', { name: 'JSON', exact: true }).click()
    for (const invalid of [
      'null',
      '[]',
      JSON.stringify({ ...config, supported_models: 'wrong' }),
    ]) {
      await page.getByLabel('JSON 配置', { exact: true }).fill(invalid)
      await page.getByRole('button', { name: '表单', exact: true }).click()
      await expect(page.getByLabel('JSON 配置', { exact: true })).toHaveValue(
        invalid,
      )
    }
    const { deployment_mapper: _removed, ...withoutMapping } = config
    await page
      .getByLabel('JSON 配置', { exact: true })
      .fill(JSON.stringify(withoutMapping))
    await page.getByRole('button', { name: '表单', exact: true }).click()
    await page.getByRole('button', { name: '保存频道' }).click()
    await expect
      .poll(async () => {
        const rows = (
          await (await request.get('/api/admin/channel', { headers })).json()
        ).data
        return JSON.parse(
          rows.find((row: { key: string }) => row.key === key).value,
        )
      })
      .toMatchObject({ ...withoutMapping, deployment_mapper: {} })

    await page.goto('/tokens')
    await page.getByRole('button', { name: '添加令牌', exact: true }).click()
    await page.getByRole('button', { name: 'JSON', exact: true }).click()
    const invalid = JSON.stringify({
      name: 'bad',
      total_quota: 1,
      channel_keys: 'wrong',
    })
    await page.getByLabel('JSON 配置', { exact: true }).fill(invalid)
    await page.getByRole('button', { name: '表单', exact: true }).click()
    await expect(page.getByLabel('JSON 配置', { exact: true })).toHaveValue(
      invalid,
    )
  } finally {
    await request.delete('/api/admin/channel/' + key, { headers })
  }
})

test('定价拒绝重复模型并保留高级费率', async ({ page, request }) => {
  await login(page)
  const headers = { 'x-admin-token': 'e2e-admin' }
  const original = (
    await (await request.get('/api/admin/pricing', { headers })).json()
  ).data
  try {
    await page.goto('/pricing')
    await expect(page.getByLabel('模型名称 1', { exact: true })).toBeVisible()
    const model = await page
      .getByLabel('模型名称 1', { exact: true })
      .inputValue()
    await page.getByRole('button', { name: '添加模型' }).click()
    await page.getByLabel('模型名称 2', { exact: true }).fill(model)
    await page.getByRole('button', { name: '保存定价' }).click()
    await expect(
      page.getByText('模型名称重复，请合并重复行', { exact: true }),
    ).toBeVisible()
    expect(
      (await (await request.get('/api/admin/pricing', { headers })).json())
        .data,
    ).toEqual(original)
    await page.reload()
    await page.getByRole('button', { name: 'JSON', exact: true }).click()
    await page.getByLabel('JSON 配置', { exact: true }).fill('{"bad":null}')
    await page.getByRole('button', { name: '表格', exact: true }).click()
    await expect(page.getByLabel('JSON 配置', { exact: true })).toHaveValue(
      '{"bad":null}',
    )
    const advanced = {
      'e2e-chat': {
        input: 1,
        output: 2,
        cache: 0,
        cache_write: 3,
        cache_write_1h: 4,
        cache_write_12h: 5,
        long_context_threshold: 272000,
        long_input_multiplier: 2,
        long_output_multiplier: 1.5,
        image_input: 5,
        image_cache: 6,
        image_output: 7,
        request: 8,
      },
    }
    await page
      .getByLabel('JSON 配置', { exact: true })
      .fill(JSON.stringify(advanced))
    await page.getByRole('button', { name: '表格', exact: true }).click()
    await page.getByRole('button', { name: '高级费率' }).click()
    await expect(page.getByLabel('12 小时缓存写入', { exact: true })).toHaveValue('5')
    await expect(page.getByLabel('长上下文阈值（输入 Token）')).toHaveValue('272000')
    const imagePrice = page.getByLabel('图像输出', { exact: true })
    await expect(imagePrice).toHaveValue('7')
    await imagePrice.fill('9')
    advanced['e2e-chat'].image_output = 9
    await page.getByRole('button', { name: '费用试算' }).click()
    await page.getByLabel('未缓存输入', { exact: true }).fill('272001')
    await page.getByLabel('写入总数', { exact: true }).fill('10')
    await page.getByLabel('其中 12 小时写入', { exact: true }).fill('5')
    await expect(page.getByLabel('试算费用 1', { exact: true })).toHaveText('$0.54559')
    await page.getByRole('button', { name: '保存定价' }).click()
    await expect
      .poll(
        async () =>
          (await (await request.get('/api/admin/pricing', { headers })).json())
            .data,
      )
      .toEqual(advanced)
  } finally {
    await request.post('/api/admin/pricing', { headers, data: original })
  }
})

test('损坏历史可恢复，流式请求可取消，业务鉴权失败不退出管理登录', async ({
  page,
}) => {
  await login(page)
  await page.evaluate(() =>
    localStorage.setItem('api-test-history', '[null,{},{"endpoint":123}]'),
  )
  await page.goto('/api-test')
  await page.getByLabel('API 令牌', { exact: true }).fill('e2e-business')
  await page.getByLabel('请求体', { exact: true }).fill(
    JSON.stringify({
      model: 'e2e-chat',
      messages: [{ role: 'user', content: 'test' }],
      stream: true,
      test_slow: true,
    }),
  )
  await page.getByRole('button', { name: '发送请求', exact: true }).click()
  await expect(page.locator('pre')).toContainText('等待后续数据')
  await page.getByRole('button', { name: '取消请求', exact: true }).click()
  await expect(page.getByText('请求已取消', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: '发送请求', exact: true }),
  ).toBeEnabled()
  await page
    .getByLabel('API 令牌', { exact: true })
    .fill('invalid-business-token')
  await page.getByRole('button', { name: '发送请求', exact: true }).click()
  await expect(page.locator('pre')).toContainText('error')
  await expect(page.getByRole('button', { name: '退出登录' })).toBeVisible()
})

test('总览快捷创建、列表筛选、按需读取详情及关闭后恢复焦点', async ({
  page,
}) => {
  await login(page)
  await page.getByRole('link', { name: '添加频道' }).click()
  await expect(page.getByRole('dialog', { name: '添加频道' })).toBeVisible()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  const search = page.getByLabel('搜索频道')
  const filter = page.getByLabel('筛选频道')
  await pick(filter, 'Claude')
  await expect(
    page.getByText('未找到匹配的频道', { exact: false }),
  ).toBeVisible()
  await pick(filter, 'OpenAI')
  const filtered = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/admin/channels/search') &&
      r.request().postDataJSON()?.term === 'e2e-upstream',
  )
  await search.fill('e2e-upstream')
  const edit = page.getByRole('button', { name: '编辑 本地测试频道' })
  await expect(edit).toBeVisible()
  const detail = page.waitForResponse((r) =>
    r.url().endsWith('/api/admin/catalog/channels/e2e-upstream'),
  )
  await edit.click()
  expect((await detail).status()).toBe(200)
  expect((await filtered).status()).toBe(200)
  await expect(page.getByLabel('频道名称', { exact: true })).toHaveValue(
    '本地测试频道',
  )
  await page.keyboard.press('Escape')
  await expect(edit).toBeFocused()
  await expect(filter).toHaveText('OpenAI')
  await expect(search).toHaveValue('e2e-upstream')
})

test('跨标签页退出清理正在编辑的管理员数据', async ({ page, context }) => {
  await login(page)
  const other = await context.newPage()
  await other.goto('/tokens')
  await other.getByRole('button', { name: '编辑 本地测试令牌' }).click()
  await expect(other.getByLabel('令牌标识')).toHaveValue('e2e-business')
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(other.getByRole('heading', { name: '管理控制台' })).toBeVisible()
  await expect(other.getByLabel('令牌标识')).toHaveCount(0)
})

test('快捷跳转遵循权限，总览可直接打开单条配置', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('heading', { name: '管理控制台' }).waitFor()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('combobox', { name: '搜索页面' })).toBeVisible()
  await expect(page.getByRole('option', { name: /频道管理/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await login(page)
  await page.getByText('本地测试令牌', { exact: true }).click()
  await expect(page.getByLabel('令牌名称', { exact: true })).toHaveValue(
    '本地测试令牌',
  )
  expect(page.url()).not.toContain('e2e-business')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: '搜索页面' }).fill('pricing')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '定价管理' })).toBeVisible()
})

test('从频道预填原生请求，在用量明细核对计费和筛选结果', async ({ page }) => {
  await login(page)
  await page.goto('/channels')
  await page.getByRole('link', { name: '测试 本地测试频道' }).click()
  await expect(page.locator('#test-body')).toHaveValue(/"model": "e2e-chat"/)
  await page.locator('#test-token').fill('e2e-business')
  await page.getByRole('button', { name: '发送请求' }).click()
  await expect(page.locator('pre')).toContainText('本地代理测试成功')
  await page.goto('/')
  await page.getByRole('button', { name: '24 小时' }).click()
  await page.getByRole('button', { name: 'Token 用量', exact: false }).click()
  await page.getByRole('button', { name: '费用排行' }).click()
  await page.getByRole('button', { name: '按模型' }).click()
  await expect(page.getByRole('link', { name: /e2e-chat/ })).toBeVisible()
  await page.getByRole('button', { name: '按频道' }).click()
  await page.getByRole('link', { name: /e2e-upstream/ }).click()
  await expect(page.getByLabel('频道标识')).toHaveText('e2e-upstream')
  await page.locator('summary').first().click()
  await expect(page.getByText('文本输入').first()).toBeVisible()
  const details = page.locator('details[open]').first()
  await expect(details.getByText('总耗时')).toBeVisible()
  await expect(details.getByText('HTTP 200')).toBeVisible()
  await expect(details.getByText('输入缓存命中率')).toBeVisible()
  await pick(page.getByRole('combobox', { name: '计费状态' }), '待结算')
  await expect(page.getByText('没有符合条件的计费记录')).toBeVisible()
  await page.goBack()
  await page.goBack()
  await page.getByRole('button', { name: '用量趋势' }).click()
  await expect(page.getByRole('button', { name: '24 小时' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(
    page.getByRole('button', { name: 'Token 用量', exact: false }),
  ).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/tokens')
  const list = page.getByRole('button', { name: '列表视图' })
  await expect(list).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '卡片视图' }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: '卡片视图' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await list.click()
  await page.getByRole('link', { name: '查看用量 本地测试令牌' }).click()
  await expect(page.locator('summary').first()).toContainText('e2e-chat')
  expect(page.url()).not.toContain('e2e-business')
})

test('月订阅用完后拦截请求，修改额度保留用量', async ({
  page,
  request,
}, info) => {
  await login(page)
  const key = 'monthly-' + info.project.name
  const headers = { 'x-admin-token': 'e2e-admin' }
  const send = () =>
    request.post('/v1/chat/completions', {
      headers: { Authorization: 'Bearer ' + key },
      data: { model: 'e2e-chat', messages: [{ role: 'user', content: 'hi' }] },
    })
  await page.goto('/tokens?new')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('令牌标识').fill(key)
  await dialog.getByLabel('令牌名称').fill(key)
  const resetDay = dialog.getByRole('combobox', { name: '每月重置日' })
  await expect(resetDay).toBeHidden()
  await dialog.getByRole('button', { name: '按月订阅' }).click()
  await expect(resetDay).toHaveText('1 日')
  await resetDay.click()
  await expect(page.getByRole('option')).toHaveCount(29)
  await expect(
    page.getByRole('option', { name: '28 日', exact: true }),
  ).toHaveCount(1)
  await page.getByRole('option', { name: '每月最后一天', exact: true }).click()
  await expect(dialog.getByText(/每月最后一天 00:00 UTC/)).toBeVisible()
  await dialog.getByRole('button', { name: 'JSON', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('大于 0')
  await dialog.getByRole('button', { name: '$20', exact: true }).click()
  await dialog.getByRole('button', { name: 'JSON', exact: true }).click()
  const json = dialog.getByLabel('JSON 配置', { exact: true })
  const plan = JSON.parse(await json.inputValue())
  expect(plan.monthly_reset_day).toBe(31)
  await json.fill(JSON.stringify({ ...plan, monthly_reset_day: 32 }))
  await dialog.getByRole('button', { name: '表单' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await json.fill(JSON.stringify(plan))
  await dialog.getByRole('button', { name: '表单' }).click()
  await expect(resetDay).toHaveText('每月最后一天')
  await expect(dialog.getByLabel('每月额度')).toHaveValue('20000000')
  await dialog.getByLabel('每月额度').fill('10')
  await dialog.getByRole('button', { name: '保存令牌' }).click()
  try {
    await expect(dialog).toBeHidden()
    await expect(page.getByText('按月订阅', { exact: true })).toBeVisible()
    expect((await send()).status()).toBe(200)
    const used = async () => {
      const reply = await request.post('/api/admin/tokens/search', {
        headers,
        data: { term: key },
      })
      return (await reply.json()).data.items[0].monthly_usage
    }
    await expect.poll(used).toBeGreaterThanOrEqual(10)
    expect((await send()).status()).toBe(402)
    await page.reload()
    await page.getByRole('button', { name: '编辑 ' + key }).click()
    await expect(
      dialog.getByRole('button', { name: '按月订阅' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(resetDay).toHaveText('每月最后一天')
    await resetDay.click()
    await page.getByRole('option', { name: '15 日', exact: true }).click()
    await expect(dialog.getByText(/按新周期重新统计/)).toBeVisible()
    await dialog.getByLabel('每月额度').fill('100')
    await dialog.getByLabel('每日额度').fill('1')
    await dialog.getByRole('button', { name: '保存令牌' }).click()
    await expect(dialog).toBeHidden()
    await expect(
      page.getByRole('link', { name: '查看用量 ' + key }),
    ).toContainText('今日已用尽')
    expect((await send()).status()).toBe(402)
    await page.getByRole('button', { name: '编辑 ' + key }).click()
    await expect(resetDay).toHaveText('15 日')
    await dialog.getByLabel('每日额度').clear()
    await dialog.getByRole('button', { name: '保存令牌' }).click()
    await expect(dialog).toBeHidden()
    expect(await used()).toBeGreaterThanOrEqual(10)
    expect((await send()).status()).toBe(200)
  } finally {
    await request.delete('/api/admin/token/' + key, { headers })
  }
})

test('短屏下拉菜单保持可见，键盘关闭后焦点回到频道表单', async ({ page }) => {
  await login(page)
  const { width } = page.viewportSize()!
  await page.setViewportSize({ width, height: 480 })
  await page.goto('/channels?new')
  const trigger = page.getByRole('combobox', { name: '频道类型' })
  await trigger.click()
  const menu = page.getByRole('listbox')
  await expect(menu).toBeVisible()
  const bounds = await menu.boundingBox()
  expect(bounds!.x).toBeGreaterThanOrEqual(0)
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(480)
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(trigger).toBeFocused()
  await trigger.press('Enter')
  await expect(
    page.getByRole('option', { name: 'Azure OpenAI', exact: true }),
  ).toBeFocused()
  await page.keyboard.press('End')
  const last = page.getByRole('option', { name: 'Azure OpenAI Responses' })
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport()
  await last.press('Enter')
  await expect(trigger).toHaveText('Azure OpenAI Responses')
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('筛选可还原全部，取消重置不会改变额度', async ({ page }) => {
  await login(page)
  await page.goto('/usage')
  const status = page.getByRole('combobox', { name: '计费状态' })
  await pick(status, '待结算')
  await expect(page).toHaveURL(/status=pending/)
  await pick(status, '全部记录')
  await expect(page).not.toHaveURL(/status=/)
  await page.goto('/tokens')
  const scope = page.getByRole('combobox', { name: '筛选令牌' })
  await pick(scope, '指定频道')
  await pick(scope, '全部范围')
  const reset = page.getByRole('button', { name: '重置 本地测试令牌 额度' })
  await reset.click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: '取消' })
    .click()
  await expect(reset).toBeFocused()
})

test('用量与性能图共用筛选，点击时段只筛选流水', async ({ page, request }) => {
  const response = await request.post('/v1/chat/completions', {
    headers: { Authorization: 'Bearer e2e-business' },
    data: { model: 'e2e-chat', stream: true },
  })
  expect(await response.text()).toContain('[DONE]')
  await login(page)
  await page.goto('/usage')
  const choose = (label: string, value: string) =>
    pick(page.getByRole('combobox', { name: label, exact: true }), value)
  const usage = page.getByRole('region', { name: '用量趋势' })
  const speed = page.getByRole('region', { name: '性能趋势' })
  await choose('令牌', '本地测试令牌')
  await choose('模型名称', 'e2e-chat')
  await choose('频道标识', 'e2e-upstream')
  await choose('计费状态', '已结算')
  await choose('用量趋势指标', 'Token 用量')
  await choose('性能趋势指标', '首个输出')
  await expect(usage.getByRole('button')).toHaveCount(7)
  await expect(speed.locator('strong')).toContainText('ms')
  expect(page.url()).toMatch(/token=.*model=e2e-chat.*channel=e2e-upstream.*status=settled/)
  expect(page.url()).not.toContain('e2e-business')
  await page.getByRole('button', { name: '24 小时' }).click()
  await expect(usage.getByRole('button')).toHaveCount(24)
  await expect(speed.getByRole('button')).toHaveCount(24)
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 460 })
  await page.route('**/api/admin/usage/events?*bucket=*', async route => {
    await page.getByText('正在读取明细…').waitFor()
    await route.continue()
  })
  await speed.getByRole('button', { name: /ms · 查看明细/ }).last().click()
  await expect(page).toHaveURL(/bucket=/)
  await expect(usage.locator('button[aria-pressed=true]')).toHaveCount(1)
  await expect(page.locator('summary').first()).toContainText('本地测试令牌')
  await expect(page.locator('summary').first()).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: '清除时段筛选' }).click()
  await expect(page).not.toHaveURL(/bucket=/)
  await page.getByRole('button', { name: '30 天' }).click()
  await expect(usage.getByRole('button')).toHaveCount(30)
  await expect(page.getByLabel('性能趋势指标')).toHaveText('首个输出')
  await page.getByRole('button', { name: '重置', exact: true }).click()
  await expect(page).toHaveURL(/usage\?days=30$/)
  await expect(page.getByRole('combobox', { name: '令牌', exact: true })).toHaveText('全部令牌')
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
})
