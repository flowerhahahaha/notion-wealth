const API = 'https://api.notion.com/v1';
const selectFields = { type: '收支类型', category: '大类', subcategory: '小类', account: '账户' };

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return res.status(200).end();
  }
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return res.status(405).json({ success: false, error: '不支持的请求方法' });
  }
  const token = process.env.NOTION_TOKEN?.trim();
  const databaseId = process.env.NOTION_DATABASE_ID?.trim();
  if (!token || !databaseId) return res.status(500).json({ success: false, error: '请设置 NOTION_TOKEN 和 NOTION_DATABASE_ID' });
  const databasePath = '/databases/' + encodeURIComponent(databaseId);
  async function notion(path, method = 'GET', body) {
    const response = await fetch(API + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Notion-Version': '2022-06-28' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error('Notion ' + response.status + ' · ' + data.message);
    return data;
  }

  async function readOptions() {
    const database = await notion(databasePath);
    const options = {};
    for (const [key, name] of Object.entries(selectFields)) {
      const property = database.properties?.[name];
      if (property?.type !== 'select') throw new Error('请确认 Notion 的「' + name + '」是单选属性。');
      options[key] = property.select.options.map(option => option.name);
    }
    return options;
  }

  try {
    if (req.method === 'GET' && req.query?.mode === 'options') {
      return res.status(200).json({ success: true, options: await readOptions() });
    }
    if (req.method === 'GET') {
      const records = [];
      let cursor;
      do {
        const result = await notion(databasePath + '/query', 'POST', { page_size: 100, start_cursor: cursor });
        for (const page of result.results) {
          const p = page.properties;
          const date = (p.Date?.title ?? []).map(part => part.plain_text ?? part.text?.content ?? '').join('');
          if (!date) continue;
          records.push({
            id: page.id,
            date,
            amount: p['金额']?.number ?? 0,
            ...Object.fromEntries(Object.entries(selectFields).map(([key, name]) => [key, p[name]?.select?.name ?? ''])),
            note: (p['备注']?.rich_text ?? []).map(part => part.plain_text ?? part.text?.content ?? '').join(''),
          });
        }
        cursor = result.has_more ? result.next_cursor : undefined;
      } while (cursor);
      return res.status(200).json({ success: true, data: records, total: records.length, filtered: records.length });
    }

    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { return res.status(400).json({ success: false, error: '请求体格式错误' }); }
    const { date, amount, type, note } = body ?? {};
    const { date, amount, type, note, account } = body ?? {};
    const parsed = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date) : null;
    if (!parsed || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date || !Number.isFinite(Number(amount)) || Number(amount) <= 0 || !type) {
      return res.status(400).json({ success: false, error: '请填写有效的日期、金额和收支类型。' });
    }
    if (typeof account !== "string" || !account.trim()) {
      return res.status(400).json({ success: false, error: "请选择账户，账户为必填项。" });
    }
    const options = await readOptions();
    const properties = { Date: { title: [{ text: { content: date } }] }, 金额: { number: Number(amount) } };
    for (const [key, name] of Object.entries(selectFields)) {
      const value = body[key];
      if (!value) continue;
      if (!options[key].includes(value)) return res.status(400).json({ success: false, error: '「' + name + '」选项已变更，请刷新后重选。' });
      properties[name] = { select: { name: value } };
    }
    if (typeof note === 'string' && note.trim()) properties.备注 = { rich_text: [{ text: { content: note.slice(0, 2000) } }] };
    const page = await notion('/pages', 'POST', { parent: { database_id: databaseId }, properties });
    return res.status(200).json({ success: true, id: page.id });
  } catch (error) {
    return res.status(502).json({ success: false, error: error.message });
  }
};
};
