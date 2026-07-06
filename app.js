/**
 * 冰箱食材管家 — 核心应用逻辑
 * 纯前端 PWA，数据全部存储在 LocalStorage，无需注册、无后端依赖
 */

// ==================== 数据管理 ====================
const DataManager = {
  STORAGE_KEY: 'fridge_inventory',
  HISTORY_KEY: 'fridge_history',
  SETTINGS_KEY: 'fridge_settings',

  getInventory() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  },

  saveInventory(items) {
    localStorage.setItem(this.STORAGE_KEY, JSON.stringify(items));
  },

  getHistory() {
    try {
      const raw = localStorage.getItem(this.HISTORY_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  },

  saveHistory(records) {
    // 只保留最近 500 条
    const trimmed = records.slice(-500);
    localStorage.setItem(this.HISTORY_KEY, JSON.stringify(trimmed));
  },

  getSettings() {
    try {
      const raw = localStorage.getItem(this.SETTINGS_KEY);
      return raw ? JSON.parse(raw) : { apiProvider: 'deepseek', apiKey: '' };
    } catch { return { apiProvider: 'deepseek', apiKey: '' }; }
  },

  saveSettings(settings) {
    localStorage.setItem(this.SETTINGS_KEY, JSON.stringify(settings));
  },

  /** 导出全部数据为 JSON */
  exportJSON() {
    return JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      inventory: this.getInventory(),
      history: this.getHistory(),
      settings: this.getSettings()
    }, null, 2);
  },

  /** 从 JSON 字符串导入数据 */
  importJSON(jsonStr) {
    const data = JSON.parse(jsonStr);
    if (!data || data.version !== 1) throw new Error('数据格式不兼容');
    if (data.inventory) this.saveInventory(data.inventory);
    if (data.history) this.saveHistory(data.history);
    if (data.settings) this.saveSettings(data.settings);
  }
};

// ==================== 食材查找 ====================
const FoodDB = {
  /** 按名称模糊搜索 */
  search(keyword) {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return FOOD_DATABASE.slice(0, 30); // 默认显示前 30 条
    return FOOD_DATABASE.filter(f =>
      f.name.includes(kw) || f.category.includes(kw) || f.id === kw
    );
  },

  /** 按 ID 精确查找 */
  findById(id) {
    return FOOD_DATABASE.find(f => f.id === id);
  },

  /** 获取所有分类 */
  getCategories() {
    return [...new Set(FOOD_DATABASE.map(f => f.category))];
  }
};

// ==================== 库存计算 ====================
const InventoryCalc = {
  /**
   * 计算食材状态
   * @returns { status: 'normal'|'warning'|'expired', daysLeft: number }
   */
  getStatus(item) {
    const now = new Date();
    const expiryDate = new Date(item.expiryDate);
    // 重置到当天零点比较
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const expDay = new Date(expiryDate.getFullYear(), expiryDate.getMonth(), expiryDate.getDate());
    const daysLeft = Math.floor((expDay - today) / (1000 * 60 * 60 * 24));

    if (daysLeft < 0) return { status: 'expired', daysLeft };
    if (daysLeft <= 3) return { status: 'warning', daysLeft };
    return { status: 'normal', daysLeft };
  },

  /** 按储存方式筛选 */
  filterByStorage(items, type) {
    if (!type || type === 'all') return items;
    return items.filter(i => i.storageType === type);
  },

  /** 按状态筛选 */
  filterByStatus(items, status) {
    if (!status || status === 'all') return items;
    return items.filter(i => this.getStatus(i).status === status);
  },

  /** 获取临期和过期汇总 */
  getAlerts(items) {
    const expired = [];
    const warning = [];
    items.forEach(item => {
      if (item.quantity <= 0) return;
      const s = this.getStatus(item);
      if (s.status === 'expired') expired.push({ ...item, daysLeft: s.daysLeft });
      if (s.status === 'warning') warning.push({ ...item, daysLeft: s.daysLeft });
    });
    return { expired, warning };
  }
};

// ==================== 操作历史 ====================
const HistoryManager = {
  /** 记录一条操作 */
  log(type, foodName, quantity, notes = '') {
    const records = DataManager.getHistory();
    records.push({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      type,        // 'in' | 'out'
      foodName,
      quantity,
      notes,
      time: new Date().toISOString()
    });
    DataManager.saveHistory(records);
  },

  /** 获取最近 N 条记录 */
  getRecent(n = 50) {
    const records = DataManager.getHistory();
    return records.reverse().slice(0, n);
  }
};

// ==================== AI 菜谱 ====================
const AIChef = {
  /**
   * 调用 DeepSeek API 生成菜谱
   * @param {Array} inventory - 当前库存
   * @param {Object} takenItem - 刚取出的食材
   * @param {string} preference - 偏好标签
   */
  async generateRecipes(inventory, takenItem, preference = '') {
    const settings = DataManager.getSettings();
    if (!settings.apiKey) {
      return this._fallback(takenItem, preference);
    }

    // 构建食材列表
    const availableFoods = inventory
      .filter(i => i.quantity > 0)
      .map(i => `${i.foodName}(${i.storageType === 'freezer' ? '冷冻' : '冷藏'},剩余${i.quantity}${i.unit || '份'})`)
      .join('、');

    const alerts = InventoryCalc.getAlerts(inventory);
    const expiringFoods = [...alerts.expired, ...alerts.warning]
      .map(i => `${i.foodName}(${i.daysLeft < 0 ? '已过期' + Math.abs(i.daysLeft) + '天' : '临期' + i.daysLeft + '天'})`)
      .join('、');

    const prefText = preference ? `\n菜品偏好：${preference}` : '';

    const prompt = `你是中国家常菜烹饪专家。用户冰箱现有食材：
${availableFoods || '（暂无其他食材）'}

${expiringFoods ? '⚠️ 临期/过期食材需要优先消耗：' + expiringFoods : ''}

用户刚取出食材：${takenItem.foodName}
${prefText}

请严格按以下要求输出 3 道菜谱：
1. 优先使用临期/过期食材
2. 每道菜包含：菜名、耗时、难度（简单/中等/困难）、所需主料（从冰箱现有食材中选）、所需辅料（需额外购买）、做法步骤（3-5步）
3. 用纯 JSON 数组格式输出，不要输出其他内容

格式示例：
[{"name":"西红柿炒鸡蛋","time":"15分钟","difficulty":"简单","mainIngredients":["鸡蛋","西红柿"],"extraIngredients":["葱","盐","糖"],"steps":["鸡蛋打散炒熟盛出","西红柿切块炒出汁","倒入炒蛋翻炒加盐糖即可"]}]`;

    try {
      const response = await this._callAPI(prompt, settings);
      // 尝试从回复中提取 JSON
      const jsonMatch = response.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const recipes = JSON.parse(jsonMatch[0]);
        if (Array.isArray(recipes) && recipes.length > 0) return recipes;
      }
      return this._fallback(takenItem, preference);
    } catch (e) {
      console.warn('AI 菜谱生成失败，使用本地菜谱:', e.message);
      return this._fallback(takenItem, preference);
    }
  },

  async _callAPI(prompt, settings) {
    if (settings.apiProvider === 'qwen') {
      // 通义千问 API
      const resp = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${settings.apiKey}`
        },
        body: JSON.stringify({
          model: 'qwen-turbo',
          messages: [
            { role: 'system', content: '你是一个中国家常菜烹饪专家。请用纯JSON格式回答，不要输出其他内容。' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.7,
          max_tokens: 2000
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.message || 'API 调用失败');
      return data.choices[0].message.content;
    } else {
      // DeepSeek API（默认）
      const resp = await fetch('https://api.deepseek.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${settings.apiKey}`
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [
            { role: 'system', content: '你是一个中国家常菜烹饪专家。请用纯JSON格式回答，不要输出其他内容。' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.7,
          max_tokens: 2000
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error?.message || 'API 调用失败');
      return data.choices[0].message.content;
    }
  },

  /** 本地兜底菜谱：按匹配度和偏好筛选 */
  _fallback(takenItem, preference) {
    let pool = FALLBACK_RECIPES.slice();

    // 按偏好过滤
    if (preference) {
      const prefLower = preference;
      const filtered = pool.filter(r =>
        r.tags.some(t => t.includes(prefLower))
      );
      if (filtered.length > 0) pool = filtered;
    }

    // 按取出食材的匹配度排序
    const scored = pool.map(r => {
      const matchCount = r.ingredients.filter(ing =>
        ing.includes(takenItem.name) || takenItem.name.includes(ing)
      ).length;
      return { ...r, _score: matchCount };
    });
    scored.sort((a, b) => b._score - a._score);

    return scored.slice(0, 3).map(({ _score, ...r }) => r);
  }
};

// ==================== 通知管理 ====================
const Notifier = {
  /** 请求通知权限 */
  async requestPermission() {
    if (!('Notification' in window)) return false;
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') return false;
    const result = await Notification.requestPermission();
    return result === 'granted';
  },

  /** 发送临期提醒通知 */
  async sendExpiryAlert(alerts) {
    const total = alerts.expired.length + alerts.warning.length;
    if (total === 0) return;

    const hasPermission = await this.requestPermission();
    if (!hasPermission) return;

    const msg = [];
    if (alerts.expired.length > 0) msg.push(`${alerts.expired.length} 种食材已过期`);
    if (alerts.warning.length > 0) msg.push(`${alerts.warning.length} 种食材即将过期`);

    new Notification('⚠️ 冰箱食材提醒', {
      body: msg.join('，') + '。打开冰箱管家查看详情。',
      icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">🧊</text></svg>',
      tag: 'fridge-expiry',
      requireInteraction: true
    });
  }
};

// ==================== UI 管理 ====================
const UI = {
  currentView: 'dashboard',
  currentFilter: { storage: 'all', status: 'all' },

  /** 初始化 */
  init() {
    this._bindTabs();
    this._bindModals();
    this._bindSearch();
    this._bindSettings();
    this.renderDashboard();
    this._checkAlertsOnLoad();
  },

  /** 切换页面 */
  showView(viewName) {
    this.currentView = viewName;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));

    const view = document.getElementById(`view-${viewName}`);
    if (view) view.classList.add('active');

    const tab = document.querySelector(`.tab-btn[data-view="${viewName}"]`);
    if (tab) tab.classList.add('active');

    switch (viewName) {
      case 'dashboard': this.renderDashboard(); break;
      case 'add': this._prepareAddForm(); break;
      case 'remove': this.renderRemovePage(); break;
      case 'recipes': this.renderRecipePage(); break;
      case 'history': this.renderHistoryPage(); break;
      case 'settings': this.renderSettingsPage(); break;
    }
  },

  _bindTabs() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => this.showView(btn.dataset.view));
    });
  },

  _bindModals() {
    // 关闭弹窗
    document.querySelectorAll('.modal-close, .modal-overlay').forEach(el => {
      el.addEventListener('click', (e) => {
        if (e.target === el || el.classList.contains('modal-close')) {
          document.querySelectorAll('.modal').forEach(m => m.classList.remove('active'));
        }
      });
    });
  },

  // ========== 首页仪表盘 ==========
  renderDashboard() {
    const inventory = DataManager.getInventory().filter(i => i.quantity > 0);
    const alerts = InventoryCalc.getAlerts(inventory);

    // 临期/过期警示条
    const alertBar = document.getElementById('alert-bar');
    const totalAlerts = alerts.expired.length + alerts.warning.length;
    if (totalAlerts > 0) {
      const parts = [];
      if (alerts.expired.length > 0) parts.push(`${alerts.expired.length} 种已过期`);
      if (alerts.warning.length > 0) parts.push(`${alerts.warning.length} 种临期`);
      alertBar.innerHTML = `⚠️ ${parts.join('，')} &nbsp;<a href="#" id="alert-filter-link">[点击查看]</a>`;
      alertBar.style.display = 'block';
      document.getElementById('alert-filter-link').onclick = (e) => {
        e.preventDefault();
        this.currentFilter.status = 'warning';
        this.renderInventoryList();
        document.getElementById('filter-status').value = 'warning';
      };
    } else {
      alertBar.style.display = 'none';
    }

    // 库存统计
    const total = inventory.reduce((s, i) => s + i.quantity, 0);
    const fridgeCount = inventory.filter(i => i.storageType === 'fridge').length;
    const freezerCount = inventory.filter(i => i.storageType === 'freezer').length;
    document.getElementById('stat-total').textContent = total;
    document.getElementById('stat-fridge').textContent = fridgeCount;
    document.getElementById('stat-freezer').textContent = freezerCount;
    document.getElementById('stat-expiring').textContent = totalAlerts;

    this.renderInventoryList();
  },

  renderInventoryList() {
    let inventory = DataManager.getInventory().filter(i => i.quantity > 0);

    // 应用筛选
    inventory = InventoryCalc.filterByStorage(inventory, this.currentFilter.storage);
    inventory = InventoryCalc.filterByStatus(inventory, this.currentFilter.status);

    // 排序：过期 > 临期 > 正常
    inventory.sort((a, b) => {
      const sa = InventoryCalc.getStatus(a);
      const sb = InventoryCalc.getStatus(b);
      const order = { expired: 0, warning: 1, normal: 2 };
      return order[sa.status] - order[sb.status];
    });

    const listEl = document.getElementById('inventory-list');
    if (inventory.length === 0) {
      listEl.innerHTML = '<div class="empty-state">🧊<br>冰箱是空的，去添加食材吧！</div>';
      return;
    }

    listEl.innerHTML = inventory.map(item => {
      const s = InventoryCalc.getStatus(item);
      const statusClass = s.status === 'expired' ? 'expired' : s.status === 'warning' ? 'warning' : '';
      const statusText = s.status === 'expired'
        ? `已过期 ${Math.abs(s.daysLeft)} 天`
        : s.status === 'warning'
          ? `临期 ${s.daysLeft} 天`
          : `还剩 ${s.daysLeft} 天`;
      const storageIcon = item.storageType === 'freezer' ? '❄️' : '🌡️';

      return `
        <div class="inventory-item ${statusClass}" onclick="UI._showItemDetail('${item.id}')">
          <div class="item-icon">${this._getFoodIcon(item.foodName)}</div>
          <div class="item-info">
            <div class="item-name">${item.foodName}</div>
            <div class="item-meta">
              <span>${storageIcon} ${item.storageType === 'freezer' ? '冷冻' : '冷藏'}</span>
              <span>📦 ${item.quantity}${item.unit || '份'}</span>
              <span>📅 ${new Date(item.expiryDate).toLocaleDateString('zh-CN')}</span>
            </div>
          </div>
          <div class="item-status ${s.status}">${statusText}</div>
        </div>`;
    }).join('');

    // 绑定筛选按钮
    document.getElementById('filter-storage').onchange = (e) => {
      this.currentFilter.storage = e.target.value;
      this.renderInventoryList();
    };
    document.getElementById('filter-status').onchange = (e) => {
      this.currentFilter.status = e.target.value;
      this.renderInventoryList();
    };
  },

  _getFoodIcon(name) {
    const map = {
      '猪': '🥩', '牛': '🥩', '羊': '🥩', '鸡': '🍗', '鸭': '🦆', '鱼': '🐟',
      '虾': '🦐', '蟹': '🦀', '蛋': '🥚', '豆腐': '🧈', '奶': '🥛', '菇': '🍄',
      '菜': '🥬', '豆': '🫘', '瓜': '🥒', '椒': '🌶️', '茄': '🍆', '卜': '🥕',
      '薯': '🥔', '葱': '🧅', '蒜': '🧄', '姜': '🫚', '果': '🍎', '莓': '🫐',
      '面': '🍜', '饺': '🥟', '包': '🥟', '酱': '🫙', '油': '🫙'
    };
    for (const [k, v] of Object.entries(map)) {
      if (name.includes(k)) return v;
    }
    return '📦';
  },

  _showItemDetail(itemId) {
    const inventory = DataManager.getInventory();
    const item = inventory.find(i => i.id === itemId);
    if (!item) return;

    const s = InventoryCalc.getStatus(item);
    document.getElementById('detail-name').textContent = item.foodName;
    document.getElementById('detail-quantity').textContent = `${item.quantity}${item.unit || '份'}`;
    document.getElementById('detail-storage').textContent = item.storageType === 'freezer' ? '❄️ 冷冻' : '🌡️ 冷藏';
    document.getElementById('detail-stored').textContent = new Date(item.storedDate).toLocaleDateString('zh-CN');
    document.getElementById('detail-expiry').textContent = new Date(item.expiryDate).toLocaleDateString('zh-CN');
    document.getElementById('detail-status').textContent =
      s.status === 'expired' ? '🔴 已过期' : s.status === 'warning' ? '🟠 临期' : '🟢 正常';

    // 快速取出按钮
    document.getElementById('btn-quick-remove').onclick = () => {
      document.querySelectorAll('.modal').forEach(m => m.classList.remove('active'));
      this._prepareRemoveForm(item);
    };

    document.getElementById('modal-detail').classList.add('active');
  },

  // ========== 添加食材 ==========
  _prepareAddForm() {
    document.getElementById('food-search').value = '';
    document.getElementById('search-results').innerHTML = '';
    document.getElementById('add-form').style.display = 'none';
    document.getElementById('food-search').focus();
    // 显示默认列表
    this._showSearchResults(FoodDB.search(''));
  },

  _bindSearch() {
    const input = document.getElementById('food-search');
    let debounceTimer;
    input.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const results = FoodDB.search(input.value);
        this._showSearchResults(results);
      }, 200);
    });

    // 分类快捷筛选
    document.getElementById('category-filter').onchange = (e) => {
      const cat = e.target.value;
      if (!cat) {
        this._showSearchResults(FoodDB.search(input.value));
      } else {
        const results = FOOD_DATABASE.filter(f => f.category === cat);
        this._showSearchResults(results);
      }
    };
  },

  _showSearchResults(results) {
    const container = document.getElementById('search-results');
    if (results.length === 0) {
      container.innerHTML = '<div class="empty-state">未找到匹配食材</div>';
      return;
    }
    container.innerHTML = results.slice(0, 50).map(f => `
      <div class="food-card" onclick="UI._selectFood('${f.id}')">
        <div class="food-card-name">${f.name}</div>
        <div class="food-card-meta">
          <span class="food-category-tag">${f.category}</span>
          <span>冷藏 ${f.fridge_days}天</span>
          ${f.freezer_days > 0 ? `<span>冷冻 ${f.freezer_days}天</span>` : '<span class="no-freeze">不宜冷冻</span>'}
        </div>
      </div>
    `).join('');
  },

  _selectFood(foodId) {
    const food = FoodDB.findById(foodId);
    if (!food) return;

    document.getElementById('add-food-name').textContent = food.name;
    const storageType = document.getElementById('add-storage-type').value;
    const defaultDays = storageType === 'freezer' ? food.freezer_days : food.fridge_days;
    document.getElementById('add-expiry-days').value = defaultDays;
    document.getElementById('add-quantity').value = 1;
    document.getElementById('add-unit').value = '份';
    document.getElementById('add-notes').value = '';
    document.getElementById('add-form').style.display = 'block';
    document.getElementById('add-food-id').value = food.id;

    // 储存方式切换时更新默认天数
    document.getElementById('add-storage-type').onchange = function () {
      const days = this.value === 'freezer' ? food.freezer_days : food.fridge_days;
      document.getElementById('add-expiry-days').value = days;
      if (this.value === 'freezer' && food.freezer_days === 0) {
        document.getElementById('add-expiry-days').value = 0;
      }
    };

    // 提交
    document.getElementById('btn-add-submit').onclick = () => this._doAddFood(food);
  },

  _doAddFood(food) {
    const qty = parseFloat(document.getElementById('add-quantity').value) || 1;
    const expiryDays = parseInt(document.getElementById('add-expiry-days').value) || 0;
    const storageType = document.getElementById('add-storage-type').value;
    const unit = document.getElementById('add-unit').value || '份';
    const notes = document.getElementById('add-notes').value;

    const now = new Date();
    const expiryDate = new Date(now);
    expiryDate.setDate(expiryDate.getDate() + expiryDays);

    const inventory = DataManager.getInventory();
    const newItem = {
      id: 'inv_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      foodId: food.id,
      foodName: food.name,
      category: food.category,
      quantity: qty,
      unit: unit,
      storageType: storageType,
      storedDate: now.toISOString(),
      expiryDate: expiryDate.toISOString(),
      customExpiryDays: expiryDays !== (storageType === 'freezer' ? food.freezer_days : food.fridge_days)
        ? expiryDays : null
    };
    inventory.push(newItem);
    DataManager.saveInventory(inventory);

    // 记录历史
    HistoryManager.log('in', food.name, qty, `${storageType === 'freezer' ? '冷冻' : '冷藏'} ${expiryDays}天${notes ? '，' + notes : ''}`);

    // UI 反馈
    this._toast(`✅ 已添加：${food.name} x${qty}`);
    this.showView('dashboard');
  },

  // ========== 取出食材 ==========
  renderRemovePage() {
    const inventory = DataManager.getInventory().filter(i => i.quantity > 0);
    const container = document.getElementById('remove-list');
    if (inventory.length === 0) {
      container.innerHTML = '<div class="empty-state">冰箱暂无食材</div>';
      return;
    }
    container.innerHTML = inventory.map(item => {
      const s = InventoryCalc.getStatus(item);
      const statusClass = s.status === 'expired' ? 'expired' : s.status === 'warning' ? 'warning' : '';
      return `
        <div class="inventory-item ${statusClass}" onclick="UI._prepareRemoveForm({
          id: '${item.id}', foodName: '${item.foodName}', quantity: ${item.quantity},
          unit: '${item.unit || '份'}', storageType: '${item.storageType}'
        })">
          <div class="item-icon">${this._getFoodIcon(item.foodName)}</div>
          <div class="item-info">
            <div class="item-name">${item.foodName}</div>
            <div class="item-meta">
              <span>📦 ${item.quantity}${item.unit || '份'}</span>
              <span>${item.storageType === 'freezer' ? '❄️冷冻' : '🌡️冷藏'}</span>
            </div>
          </div>
          <div class="item-status ${s.status}">
            ${s.status === 'expired' ? '已过期' : s.status === 'warning' ? '临期' + s.daysLeft + '天' : ''}
          </div>
        </div>`;
    }).join('');
  },

  _prepareRemoveForm(item) {
    document.getElementById('remove-item-name').textContent = item.foodName;
    document.getElementById('remove-max').textContent = item.quantity;
    document.getElementById('remove-quantity').max = item.quantity;
    document.getElementById('remove-quantity').value = 1;
    document.getElementById('remove-quantity').min = 0.01;
    document.getElementById('remove-item-data').value = JSON.stringify(item);

    document.getElementById('btn-remove-part').onclick = () => {
      const qty = parseFloat(document.getElementById('remove-quantity').value) || 0;
      if (qty <= 0 || qty > item.quantity) { this._toast('请输入有效数量'); return; }
      this._doRemoveFood(item, qty);
    };

    document.getElementById('btn-remove-all').onclick = () => {
      this._doRemoveFood(item, item.quantity);
    };

    document.getElementById('modal-remove').classList.add('active');
  },

  _doRemoveFood(item, qty) {
    const inventory = DataManager.getInventory();
    const idx = inventory.findIndex(i => i.id === item.id);
    if (idx === -1) return;

    const newQty = inventory[idx].quantity - qty;
    HistoryManager.log('out', item.foodName, qty, `剩余 ${Math.max(0, newQty)}${item.unit || '份'}`);

    if (newQty <= 0.001) {
      inventory.splice(idx, 1);
    } else {
      inventory[idx].quantity = Math.round(newQty * 1000) / 1000;
    }
    DataManager.saveInventory(inventory);

    // 关闭弹窗
    document.querySelectorAll('.modal').forEach(m => m.classList.remove('active'));
    this._toast(`✅ 已取出：${item.foodName} x${qty}`);

    // 跳转菜谱页面
    this._jumpToRecipe(item);
  },

  _jumpToRecipe(item) {
    document.getElementById('recipe-trigger-item').textContent = `${item.foodName}`;
    document.getElementById('modal-recipe-trigger').classList.add('active');

    // 自动生成
    document.getElementById('btn-recipe-go').onclick = () => {
      document.getElementById('modal-recipe-trigger').classList.remove('active');
      this.showView('recipes');
      this._generateRecipes(item);
    };

    // 5 秒自动执行
    const timer = setTimeout(() => {
      document.getElementById('modal-recipe-trigger').classList.remove('active');
      this.showView('recipes');
      this._generateRecipes(item);
    }, 5000);
    document.getElementById('btn-recipe-skip').onclick = () => {
      clearTimeout(timer);
      document.getElementById('modal-recipe-trigger').classList.remove('active');
      this.showView('dashboard');
    };
  },

  // ========== 菜谱页面 ==========
  renderRecipePage() {
    document.getElementById('recipe-results').innerHTML = `
      <div class="recipe-placeholder">
        <div style="font-size:3rem">🍳</div>
        <p>取出食材后会自动跳转到此页面</p>
        <p>也可以手动触发菜谱推荐</p>
        <button class="btn-primary" onclick="UI._manualRecipe()">✨ 手动生成菜谱</button>
      </div>`;
  },

  _manualRecipe() {
    const inventory = DataManager.getInventory().filter(i => i.quantity > 0);
    if (inventory.length === 0) {
      this._toast('冰箱暂无食材');
      return;
    }
    // 随机选一个食材作为"取出的"
    const randomItem = inventory[Math.floor(Math.random() * inventory.length)];
    this._generateRecipes(randomItem);
  },

  async _generateRecipes(takenItem) {
    const container = document.getElementById('recipe-results');
    const pref = document.getElementById('recipe-preference').value || '';
    container.innerHTML = '<div class="loading-spinner">🤖 AI 正在生成菜谱...</div>';

    const inventory = DataManager.getInventory();
    const recipes = await AIChef.generateRecipes(inventory, takenItem, pref);

    if (!recipes || recipes.length === 0) {
      container.innerHTML = '<div class="empty-state">😔 暂无推荐菜谱，请检查 API 设置或网络</div>';
      return;
    }

    // 偏好切换按钮
    const prefTags = ['', '快手菜', '减脂餐', '素食', '儿童餐'];

    container.innerHTML = `
      <div class="recipe-pref-tags">
        ${prefTags.map(t => `<button class="pref-tag ${pref === t ? 'active' : ''}"
          onclick="document.getElementById('recipe-preference').value='${t}';UI._generateRecipes({foodName:'${takenItem.foodName}'})">
          ${t || '全部'}</button>`).join('')}
      </div>
      ${recipes.map((r, i) => `
        <div class="recipe-card">
          <div class="recipe-header">
            <span class="recipe-number">${i + 1}</span>
            <span class="recipe-name">${r.name}</span>
          </div>
          <div class="recipe-meta">
            <span>⏱ ${r.time || '未知'}</span>
            <span>📊 ${r.difficulty || '未知'}</span>
          </div>
          <div class="recipe-section">
            <div class="recipe-section-title">🍖 主料（冰箱已有）</div>
            <div class="recipe-tags">${(r.mainIngredients || []).map(x => `<span class="recipe-tag main">${x}</span>`).join('')}</div>
          </div>
          <div class="recipe-section">
            <div class="recipe-section-title">🛒 辅料（需购买）</div>
            <div class="recipe-tags">${(r.extraIngredients || []).map(x => `<span class="recipe-tag extra">${x}</span>`).join('')}</div>
          </div>
          <div class="recipe-section">
            <div class="recipe-section-title">📝 步骤</div>
            <ol class="recipe-steps">${(r.steps || []).map(s => `<li>${s}</li>`).join('')}</ol>
          </div>
        </div>
      `).join('')}
    `;
  },

  // ========== 历史记录 ==========
  renderHistoryPage() {
    const records = HistoryManager.getRecent(100);
    const container = document.getElementById('history-list');

    if (records.length === 0) {
      container.innerHTML = '<div class="empty-state">📋<br>暂无操作记录</div>';
      return;
    }

    container.innerHTML = records.map(r => `
      <div class="history-item">
        <div class="history-icon">${r.type === 'in' ? '📥' : '📤'}</div>
        <div class="history-info">
          <div class="history-title">${r.type === 'in' ? '存入' : '取出'} ${r.foodName} ×${r.quantity}</div>
          <div class="history-meta">
            <span>${new Date(r.time).toLocaleString('zh-CN')}</span>
            ${r.notes ? `<span>${r.notes}</span>` : ''}
          </div>
        </div>
      </div>
    `).join('');
  },

  // ========== 设置页面 ==========
  renderSettingsPage() {
    const settings = DataManager.getSettings();
    document.getElementById('setting-api-provider').value = settings.apiProvider || 'deepseek';
    document.getElementById('setting-api-key').value = settings.apiKey || '';

    document.getElementById('btn-save-settings').onclick = () => {
      settings.apiProvider = document.getElementById('setting-api-provider').value;
      settings.apiKey = document.getElementById('setting-api-key').value.trim();
      DataManager.saveSettings(settings);
      this._toast('✅ 设置已保存');
    };

    document.getElementById('btn-export').onclick = () => {
      const json = DataManager.exportJSON();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fridge-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      this._toast('📥 数据已导出');
    };

    document.getElementById('btn-import').onclick = () => {
      document.getElementById('import-file').click();
    };
    document.getElementById('import-file').onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          DataManager.importJSON(ev.target.result);
          this._toast('✅ 数据已导入');
          this.showView('dashboard');
        } catch (err) {
          this._toast('❌ 导入失败：' + err.message);
        }
      };
      reader.readAsText(file);
    };

    document.getElementById('btn-clear-data').onclick = () => {
      if (confirm('⚠️ 确认清除全部数据？此操作不可恢复！\n建议先导出数据备份。')) {
        localStorage.removeItem(DataManager.STORAGE_KEY);
        localStorage.removeItem(DataManager.HISTORY_KEY);
        this._toast('🗑️ 数据已清除');
        this.showView('dashboard');
      }
    };
  },

  // ========== 工具方法 ==========
  _checkAlertsOnLoad() {
    const inventory = DataManager.getInventory().filter(i => i.quantity > 0);
    const alerts = InventoryCalc.getAlerts(inventory);
    Notifier.sendExpiryAlert(alerts);
  },

  _toast(msg) {
    let toast = document.getElementById('toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'toast';
      toast.style.cssText = `
        position:fixed; bottom:80px; left:50%; transform:translateX(-50%);
        background:rgba(0,0,0,0.85); color:white; padding:12px 24px;
        border-radius:24px; z-index:9999; font-size:14px;
        transition:opacity 0.3s; white-space:nowrap;
      `;
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.opacity = '1';
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { toast.style.opacity = '0'; }, 2000);
  }
};

// ==================== 初始化分类筛选下拉框 ====================
function initCategoryFilter() {
  const select = document.getElementById('category-filter');
  if (!select) return;
  const categories = FoodDB.getCategories();
  select.innerHTML = '<option value="">全部类别</option>' +
    categories.map(c => `<option value="${c}">${c}</option>`).join('');
}

// ==================== PWA 注册 ====================
function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js')
      .then(reg => console.log('✅ Service Worker 已注册'))
      .catch(err => console.warn('Service Worker 注册失败:', err));
  }
}

// ==================== 启动 ====================
document.addEventListener('DOMContentLoaded', () => {
  initCategoryFilter();
  UI.init();
  registerSW();
});
