import { computeLevelStats } from './core.js';

const el = {
  refreshBtn: document.getElementById('refreshBtn'),
  loginBtn: document.getElementById('loginBtn'),
  loggedOutCard: document.getElementById('loggedOutCard'),
  accountCard: document.getElementById('accountCard'),
  userAvatar: document.getElementById('userAvatar'),
  userName: document.getElementById('userName'),
  userLevel: document.getElementById('userLevel'),
  userCoins: document.getElementById('userCoins'),
  estimateText: document.getElementById('estimateText'),
  expProgressText: document.getElementById('expProgressText'),
  expProgressBar: document.getElementById('expProgressBar'),
  todayExpBadge: document.getElementById('todayExpBadge'),
  taskLoginStatus: document.getElementById('taskLoginStatus'),
  taskWatchStatus: document.getElementById('taskWatchStatus'),
  taskShareStatus: document.getElementById('taskShareStatus'),
  taskCoinStatus: document.getElementById('taskCoinStatus'),
  runBtn: document.getElementById('runBtn'),
  runBtnSpinner: document.getElementById('runBtnSpinner'),
  runBtnText: document.getElementById('runBtnText'),
  saveToast: document.getElementById('saveToast'),
  enableWatch: document.getElementById('enableWatch'),
  enableShare: document.getElementById('enableShare'),
  enableCoin: document.getElementById('enableCoin'),
  targetCoins: document.getElementById('targetCoins'),
  reserveCoins: document.getElementById('reserveCoins'),
  coinWithLike: document.getElementById('coinWithLike'),
  autoRunDaily: document.getElementById('autoRunDaily'),
  customBvids: document.getElementById('customBvids'),
  clearLogsBtn: document.getElementById('clearLogsBtn'),
  logList: document.getElementById('logList')
};

let saveToastTimer = null;
let bvidSaveTimer = null;

function sendMessage(payload) {
  return chrome.runtime.sendMessage(payload);
}

function setRunningUi(running) {
  el.runBtn.disabled = running;
  el.runBtnSpinner.classList.toggle('hidden', !running);
  el.runBtnText.textContent = running ? '正在执行任务...' : '一键获取今日经验';
}

function showSaveToast() {
  el.saveToast.classList.remove('hidden');
  clearTimeout(saveToastTimer);
  saveToastTimer = setTimeout(() => {
    el.saveToast.classList.add('hidden');
  }, 1400);
}

function setStatusPill(node, done, doneText, pendingText) {
  node.textContent = done ? doneText : pendingText;
  node.classList.toggle('done', done);
  node.classList.toggle('pending', !done);
}

function renderStatus(status, config) {
  if (!status || !status.isLogin) {
    el.loggedOutCard.classList.remove('hidden');
    el.accountCard.classList.add('hidden');
    el.todayExpBadge.textContent = '0 / 65 EXP';
    setStatusPill(el.taskLoginStatus, false, '已完成 (+5)', '未登录');
    setStatusPill(el.taskWatchStatus, false, '已完成 (+5)', '待完成');
    setStatusPill(el.taskShareStatus, false, '已完成 (+5)', '待完成');
    setStatusPill(el.taskCoinStatus, false, '50 / 50', '0 / 50');
    el.runBtn.disabled = true;
    return;
  }

  el.loggedOutCard.classList.add('hidden');
  el.accountCard.classList.remove('hidden');

  const { user, reward } = status;
  const stats = computeLevelStats(user.levelInfo, reward, config);

  el.userAvatar.src = user.face || 'icons/icon48.png';
  el.userName.textContent = user.uname;
  el.userLevel.textContent = `Lv.${stats.currentLevel}`;
  el.userCoins.textContent = String(user.money);

  if (stats.isMaxLevel) {
    el.expProgressText.textContent = `${stats.currentExp} (Lv.6 已满级)`;
    el.estimateText.textContent = '已达最高等级';
  } else {
    el.expProgressText.textContent = `${stats.currentExp} / ${stats.nextExp}`;
    el.estimateText.textContent = `满额约 ${stats.estimatedDaysMax} 天升级`;
  }
  el.expProgressBar.style.width = `${stats.progressPercent}%`;

  el.todayExpBadge.textContent = `${stats.todayEarnedExp} / ${stats.todayMaxExp} EXP`;
  setStatusPill(el.taskLoginStatus, reward.login, '已完成 (+5)', '待获取');
  setStatusPill(el.taskWatchStatus, reward.watch, '已完成 (+5)', '待完成');
  setStatusPill(el.taskShareStatus, reward.share, '已完成 (+5)', '待完成');

  const targetCoinExp = Math.max(0, Math.min(5, Number(config.targetCoins) || 0)) * 10;
  const coinDone = config.enableCoin ? reward.coin >= targetCoinExp : reward.coin >= 50;
  setStatusPill(el.taskCoinStatus, coinDone, `${reward.coin} / 50`, `${reward.coin} / 50`);
}

function renderConfig(config) {
  el.enableWatch.checked = Boolean(config.enableWatch);
  el.enableShare.checked = Boolean(config.enableShare);
  el.enableCoin.checked = Boolean(config.enableCoin);
  el.targetCoins.value = String(config.targetCoins ?? 5);
  el.reserveCoins.value = String(config.reserveCoins ?? 0);
  el.coinWithLike.checked = Boolean(config.coinWithLike);
  el.autoRunDaily.checked = Boolean(config.autoRunDaily);
  el.customBvids.value = config.customBvids || '';
}

function renderLogs(logs) {
  el.logList.replaceChildren();
  if (!Array.isArray(logs) || logs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'log-empty';
    empty.textContent = '暂无记录，点击上方按钮开始执行。';
    el.logList.appendChild(empty);
    return;
  }

  for (const item of [...logs].reverse()) {
    const row = document.createElement('div');
    row.className = `log-entry ${item.level || 'info'}`;
    row.textContent = `[${item.time || '--:--:--'}] ${item.message || ''}`;
    el.logList.appendChild(row);
  }
}

function renderState(state) {
  renderConfig(state.config);
  setRunningUi(Boolean(state.isRunning));
  renderStatus(state.lastStatus, state.config);
  if (!state.isRunning && state.lastStatus?.isLogin) {
    el.runBtn.disabled = false;
  }
  renderLogs(state.logs);
}

function readConfigFromUi() {
  const targetCoins = Math.max(0, Math.min(5, Number(el.targetCoins.value) || 0));
  const reserveCoins = Math.max(0, Number(el.reserveCoins.value) || 0);
  return {
    enableWatch: el.enableWatch.checked,
    enableShare: el.enableShare.checked,
    enableCoin: el.enableCoin.checked,
    targetCoins,
    reserveCoins,
    coinWithLike: el.coinWithLike.checked,
    autoRunDaily: el.autoRunDaily.checked,
    customBvids: el.customBvids.value
  };
}

async function saveCurrentConfig() {
  const config = readConfigFromUi();
  const res = await sendMessage({ type: 'SAVE_CONFIG', config });
  if (res?.ok) {
    showSaveToast();
  }
}

async function loadState(refresh = true) {
  const res = await sendMessage({ type: 'GET_STATE', refresh });
  if (res?.ok && res.state) {
    renderState(res.state);
  }
}

el.userAvatar.addEventListener('error', () => {
  if (!el.userAvatar.src.endsWith('icons/icon48.png')) {
    el.userAvatar.src = 'icons/icon48.png';
  }
});

el.loginBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://passport.bilibili.com/login' });
});

el.refreshBtn.addEventListener('click', async () => {
  await loadState(true);
});

el.runBtn.addEventListener('click', async () => {
  setRunningUi(true);
  try {
    const res = await sendMessage({ type: 'RUN_TASKS' });
    if (res?.state) {
      renderState(res.state);
    }
  } finally {
    setRunningUi(false);
  }
});

el.clearLogsBtn.addEventListener('click', async () => {
  const res = await sendMessage({ type: 'CLEAR_LOGS' });
  if (res?.ok) {
    renderLogs([]);
  }
});

for (const input of [
  el.enableWatch,
  el.enableShare,
  el.enableCoin,
  el.targetCoins,
  el.reserveCoins,
  el.coinWithLike,
  el.autoRunDaily
]) {
  input.addEventListener('change', saveCurrentConfig);
}

el.customBvids.addEventListener('input', () => {
  clearTimeout(bvidSaveTimer);
  bvidSaveTimer = setTimeout(saveCurrentConfig, 400);
});

loadState(true);
