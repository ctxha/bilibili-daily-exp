import {
  DEFAULT_CONFIG,
  executeDailyTasks,
  fetchStatus,
  formatLocalDate
} from './core.js';

const ALARM_NAME = 'bili_daily_auto_check';
const MAX_LOGS = 80;

let isRunning = false;

async function getStorage(keys) {
  return chrome.storage.local.get(keys);
}

async function setStorage(values) {
  return chrome.storage.local.set(values);
}

async function getConfig() {
  const data = await getStorage(['config']);
  return { ...DEFAULT_CONFIG, ...(data.config || {}) };
}

async function saveConfig(patch) {
  const current = await getConfig();
  const next = { ...current, ...patch };
  await setStorage({ config: next });
  await syncAlarm(next);
  return next;
}

async function appendLogs(newEntries) {
  if (!Array.isArray(newEntries) || newEntries.length === 0) {
    return [];
  }
  const data = await getStorage(['logs']);
  const existing = Array.isArray(data.logs) ? data.logs : [];
  const merged = [...existing, ...newEntries].slice(-MAX_LOGS);
  await setStorage({ logs: merged });
  return merged;
}

async function getState() {
  const data = await getStorage(['config', 'lastStatus', 'logs', 'lastRunAt', 'lastAutoRunDate']);
  return {
    config: { ...DEFAULT_CONFIG, ...(data.config || {}) },
    lastStatus: data.lastStatus || null,
    logs: Array.isArray(data.logs) ? data.logs : [],
    lastRunAt: data.lastRunAt || null,
    lastAutoRunDate: data.lastAutoRunDate || null,
    isRunning
  };
}

async function getCsrfCookie() {
  const cookie = await chrome.cookies.get({
    url: 'https://www.bilibili.com',
    name: 'bili_jct'
  });
  return cookie?.value || '';
}

async function syncAlarm(config) {
  if (config.autoRunDaily) {
    const existing = await chrome.alarms.get(ALARM_NAME);
    if (!existing) {
      chrome.alarms.create(ALARM_NAME, { periodInMinutes: 60 });
    }
  } else {
    await chrome.alarms.clear(ALARM_NAME);
  }
}

async function runDailyJob(trigger = 'manual') {
  if (isRunning) {
    return { ok: false, error: '任务正在执行中，请稍候...' };
  }

  isRunning = true;
  try {
    const config = await getConfig();
    const collectedLogs = [];
    if (trigger === 'auto') {
      collectedLogs.push({
        time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        level: 'info',
        message: '触发每日自动经验检查...'
      });
    }

    const result = await executeDailyTasks({
      fetchFn: fetch,
      getCsrfFn: getCsrfCookie,
      config,
      onLog: (entry) => collectedLogs.push(entry)
    });

    const updates = {
      lastRunAt: new Date().toISOString()
    };
    if (result.status) {
      updates.lastStatus = result.status;
    }
    if (trigger === 'auto' && result.ok && result.status?.isLogin) {
      updates.lastAutoRunDate = formatLocalDate();
    }

    await setStorage(updates);
    await appendLogs(collectedLogs);
    return result;
  } catch (err) {
    const errorEntry = {
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      level: 'error',
      message: `执行异常: ${err.message}`
    };
    await appendLogs([errorEntry]);
    return { ok: false, error: err.message };
  } finally {
    isRunning = false;
  }
}

async function maybeAutoRun() {
  const state = await getState();
  if (!state.config.autoRunDaily) {
    return;
  }
  const today = formatLocalDate();
  if (state.lastAutoRunDate === today) {
    return;
  }
  await runDailyJob('auto');
}

chrome.runtime.onInstalled.addListener(async () => {
  const config = await getConfig();
  await syncAlarm(config);
});

chrome.runtime.onStartup.addListener(async () => {
  const config = await getConfig();
  await syncAlarm(config);
  await maybeAutoRun();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    await maybeAutoRun();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message?.type) {
      case 'GET_STATE': {
        if (message.refresh) {
          try {
            const status = await fetchStatus(fetch);
            await setStorage({ lastStatus: status });
          } catch (err) {
            await appendLogs([
              {
                time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
                level: 'error',
                message: `刷新状态失败: ${err.message}`
              }
            ]);
          }
        }
        const state = await getState();
        sendResponse({ ok: true, state });
        break;
      }

      case 'RUN_TASKS': {
        const result = await runDailyJob('manual');
        const state = await getState();
        sendResponse({ ok: result.ok, result, state });
        break;
      }

      case 'SAVE_CONFIG': {
        const config = await saveConfig(message.config || {});
        sendResponse({ ok: true, config });
        break;
      }

      case 'CLEAR_LOGS': {
        await setStorage({ logs: [] });
        sendResponse({ ok: true });
        break;
      }

      default:
        sendResponse({ ok: false, error: '未知指令' });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err.message });
  });

  return true;
});
