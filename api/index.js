// Vercel Serverless API 入口
const crypto = require('crypto');

// 飞书配置（部署时需要设置环境变量）
const FEISHU = {
  appId: process.env.FEISHU_APP_ID || 'cli_a94597c7fff95cdb',
  appSecret: process.env.FEISHU_APP_SECRET || 'XwJERaQkUkAfteG13S8IrdgO1cljCEVU',
  appToken: 'Wv5obfj6TaTaQxsl6EkcNtvdnsh',
  worksTable: 'tblZdv09yVdY7WdD',
  casesTable: 'tbl5AMOJSb7Se4rh',
};

// AI配置
const AI_API_KEY = process.env.AI_API_KEY || 'sk-euyruwwmvlnrxcusuqvjyupfbeawgaqlxfztuhztctaovrbq';
const AI_API_URL = 'https://api.siliconflow.cn/v1/chat/completions';
const AI_MODEL = 'Qwen/Qwen3-8B';

// 简单的用户存储（生产环境应该用数据库）
let users = [{ id: '1', username: 'C', password: hashPassword('0108'), role: 'admin' }];
let sessions = {};

function hashPassword(pwd) {
  return crypto.createHash('sha256').update(pwd + 'content-creator-salt').digest('hex');
}

function parseBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try { resolve(JSON.parse(body)); }
      catch { resolve({}); }
    });
  });
}

// 飞书API调用
async function getFeishuToken() {
  const res = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: FEISHU.appId, app_secret: FEISHU.appSecret })
  });
  const data = await res.json();
  return data.tenant_access_token;
}

async function feishuRequest(method, path, body) {
  const token = await getFeishuToken();
  const res = await fetch(`https://open.feishu.cn/open-apis/bitable/v1/apps${path}`, {
    method,
    headers: { 
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return res.json();
}

// AI调用
async function callAI(messages) {
  const res = await fetch(AI_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${AI_API_KEY}`
    },
    body: JSON.stringify({ model: AI_MODEL, messages, max_tokens: 2000 })
  });
  const data = await res.json();
  return data.choices?.[0]?.message?.content || 'AI响应失败';
}

// 主处理函数
module.exports = async (req, res) => {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,Cookie');
  
  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  const url = new URL(req.url, `https://${req.headers.host}`);
  const path = url.pathname;
  
  try {
    // 登录
    if (path === '/api/login' && req.method === 'POST') {
      const { username, password } = await parseBody(req);
      const user = users.find(u => u.username === username && u.password === hashPassword(password));
      if (!user) {
        res.status(200).json({ success: false, message: '用户名或密码错误' });
        return;
      }
      const token = crypto.randomBytes(32).toString('hex');
      sessions[token] = { userId: user.id, username: user.username };
      res.setHeader('Set-Cookie', `token=${token}; Path=/; HttpOnly; Max-Age=${7*24*3600}; SameSite=Lax`);
      res.json({ success: true, user: { id: user.id, username: user.username, role: user.role } });
      return;
    }

    // 验证登录
    const cookies = req.headers.cookie || '';
    const tokenMatch = cookies.match(/token=([^;]+)/);
    const token = tokenMatch?.[1];
    const session = sessions[token];
    
    function requireAuth() {
      if (!session) {
        res.status(401).json({ success: false, message: '未登录' });
        return null;
      }
      return session;
    }

    // 检查登录状态
    if (path === '/api/check-auth') {
      if (session) {
        res.json({ loggedIn: true, user: { username: session.username } });
      } else {
        res.json({ loggedIn: false });
      }
      return;
    }

    // 登出
    if (path === '/api/logout') {
      if (token) delete sessions[token];
      res.setHeader('Set-Cookie', 'token=; Path=/; Max-Age=0');
      res.json({ success: true });
      return;
    }

    // 注册
    if (path === '/api/register' && req.method === 'POST') {
      const { username, password } = await parseBody(req);
      if (!username || !password) {
        res.json({ success: false, message: '请填写完整信息' });
        return;
      }
      if (users.find(u => u.username === username)) {
        res.json({ success: false, message: '用户名已存在' });
        return;
      }
      users.push({ id: String(Date.now()), username, password: hashPassword(password), role: 'user' });
      res.json({ success: true, message: '注册成功' });
      return;
    }

    // 作品库
    if (path === '/api/works' && req.method === 'GET') {
      const user = requireAuth();
      if (!user) return;
      const result = await feishuRequest('GET', `/${FEISHU.appToken}/tables/${FEISHU.worksTable}/records`);
      const works = (result.data?.items || []).map(item => ({
        id: item.record_id,
        title: item.fields['标题'] || '',
        content: item.fields['内容'] || '',
        type: item.fields['类型'] || '',
        category: item.fields['分类'] || '',
        tags: item.fields['标签'] || '',
        createdAt: item.fields['创建时间'] || ''
      })).reverse();
      res.json({ success: true, works });
      return;
    }

    if (path === '/api/works' && req.method === 'POST') {
      const user = requireAuth();
      if (!user) return;
      const { title, content, type, category, tags } = await parseBody(req);
      const now = new Date().toISOString().replace('T', ' ').substring(0, 19);
      await feishuRequest('POST', `/${FEISHU.appToken}/tables/${FEISHU.worksTable}/records`, {
        fields: { '标题': title, '内容': content, '类型': type || 'script', '分类': category, '标签': tags, '创建时间': now, '用户ID': user.username }
      });
      res.json({ success: true, message: '作品已保存到飞书' });
      return;
    }

    // 案例库
    if (path === '/api/cases' && req.method === 'GET') {
      const user = requireAuth();
      if (!user) return;
      const result = await feishuRequest('GET', `/${FEISHU.appToken}/tables/${FEISHU.casesTable}/records`);
      const cases = (result.data?.items || []).map(item => ({
        id: item.record_id,
        title: item.fields['标题'] || '',
        content: item.fields['内容'] || '',
        source: item.fields['来源'] || '',
        tags: item.fields['标签'] || '',
        category: item.fields['分类'] || '',
        createdAt: item.fields['创建时间'] || ''
      })).reverse();
      res.json({ success: true, cases });
      return;
    }

    if (path === '/api/cases' && req.method === 'POST') {
      const user = requireAuth();
      if (!user) return;
      const { title, content, source, tags, category } = await parseBody(req);
      const now = new Date().toISOString().replace('T', ' ').substring(0, 19);
      await feishuRequest('POST', `/${FEISHU.appToken}/tables/${FEISHU.casesTable}/records`, {
        fields: { '标题': title, '内容': content, '来源': source, '标签': tags, '分类': category || '其他', '创建时间': now, '用户ID': user.username }
      });
      res.json({ success: true, message: '案例已保存到飞书' });
      return;
    }

    // AI对话
    if (path === '/api/ai-chat' && req.method === 'POST') {
      const user = requireAuth();
      if (!user) return;
      const { message } = await parseBody(req);
      const response = await callAI([
        { role: 'system', content: '你是一位专业的内容创作助手，擅长抖音脚本、小红书文案、公众号文章、带货口播稿创作。' },
        { role: 'user', content: message }
      ]);
      res.json({ success: true, response });
      return;
    }

    // 链接学习
    if (path === '/api/ai-learn-url' && req.method === 'POST') {
      const user = requireAuth();
      if (!user) return;
      const { url: targetUrl } = await parseBody(req);
      
      // 简化版：直接让AI分析链接
      const response = await callAI([
        { role: 'system', content: '你是一位内容分析专家。' },
        { role: 'user', content: `请分析这个链接的内容，给出标题、分类、标签和摘要，格式：\n标题：xxx\n分类：xxx\n标签：xxx\n摘要：xxx\n\n链接：${targetUrl}` }
      ]);
      
      const now = new Date().toISOString().replace('T', ' ').substring(0, 19);
      await feishuRequest('POST', `/${FEISHU.appToken}/tables/${FEISHU.casesTable}/records`, {
        fields: { '标题': `链接学习：${targetUrl.substring(0, 30)}`, '内容': response, '来源': targetUrl, '标签': '链接学习', '分类': '学习记录', '创建时间': now, '用户ID': user.username }
      });
      
      res.json({ success: true, message: '学习完成并保存到飞书', analysis: response });
      return;
    }

    res.status(404).json({ success: false, message: '接口不存在' });
    
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: '服务器错误: ' + err.message });
  }
};