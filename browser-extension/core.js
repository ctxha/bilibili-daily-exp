export const DEFAULT_CONFIG = {
  enableWatch: false,
  enableShare: true,
  enableCoin: true,
  targetCoins: 5,
  reserveCoins: 0,
  coinWithLike: false,
  autoRunDaily: false,
  customBvids: ''
};

const API_BASE = 'https://api.bilibili.com';
const BVID_REGEX = /BV[0-9A-Za-z]{10}/g;

/**
 * Extract unique valid BV IDs from text or Bilibili URLs.
 */
export function parseBvids(input) {
  if (typeof input !== 'string' || !input.trim()) {
    return [];
  }
  const matches = input.match(BVID_REGEX);
  if (!matches) {
    return [];
  }
  return Array.from(new Set(matches));
}

/**
 * Format a Date object into local YYYY-MM-DD string.
 */
export function formatLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Format a Date object into Bilibili server timezone (UTC+8) YYYY-MM-DD string.
 */
export function formatBiliDate(date = new Date()) {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * Compute level progress, today's earned EXP, and estimated upgrade days.
 */
export function computeLevelStats(levelInfo = {}, reward = {}, config = DEFAULT_CONFIG) {
  const currentLevel = Number(levelInfo.current_level ?? 0);
  const currentExp = Number(levelInfo.current_exp ?? 0);
  const rawNextExp = levelInfo.next_exp;
  const parsedNextExp = Number(rawNextExp);
  const isMaxLevel =
    currentLevel >= 6 ||
    rawNextExp === '--' ||
    !Number.isFinite(parsedNextExp) ||
    parsedNextExp <= 0;

  const loginExp = reward.login ? 5 : 0;
  const watchExp = reward.watch ? 5 : 0;
  const shareExp = reward.share ? 5 : 0;
  const coinExp = Math.max(0, Math.min(50, Number(reward.coin ?? 0)));
  const todayEarnedExp = loginExp + watchExp + shareExp + coinExp;
  const todayMaxExp = 65;

  const nextExp = isMaxLevel ? null : parsedNextExp;
  const remainingExp = isMaxLevel ? 0 : Math.max(0, parsedNextExp - currentExp);
  const progressPercent = isMaxLevel
    ? 100
    : Math.max(0, Math.min(100, Math.round((currentExp / parsedNextExp) * 1000) / 10));

  const configuredDailyExp =
    5 +
    (config.enableWatch ? 5 : 0) +
    (config.enableShare ? 5 : 0) +
    (config.enableCoin ? Math.max(0, Math.min(5, Number(config.targetCoins) || 0)) * 10 : 0);

  const estimatedDaysMax = isMaxLevel ? 0 : Math.ceil(remainingExp / todayMaxExp);
  const estimatedDaysConfigured = isMaxLevel
    ? 0
    : configuredDailyExp > 0
      ? Math.ceil(remainingExp / configuredDailyExp)
      : null;

  return {
    currentLevel,
    currentExp,
    nextExp,
    isMaxLevel,
    remainingExp,
    progressPercent,
    todayEarnedExp,
    todayMaxExp,
    configuredDailyExp,
    estimatedDaysMax,
    estimatedDaysConfigured
  };
}

/**
 * Execute an authenticated request against Bilibili Web APIs.
 */
export async function biliRequest(fetchFn, url, options = {}) {
  const { method = 'GET', body = null, headers = {} } = options;
  const requestHeaders = { ...headers };
  let encodedBody;

  if (body !== null && body !== undefined) {
    if (body instanceof URLSearchParams) {
      encodedBody = body.toString();
    } else if (typeof body === 'object') {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(body)) {
        if (value !== undefined && value !== null) {
          params.append(key, String(value));
        }
      }
      encodedBody = params.toString();
    } else {
      encodedBody = String(body);
    }

    if (!requestHeaders['Content-Type'] && !requestHeaders['content-type']) {
      requestHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    }
  }

  const response = await fetchFn(url, {
    method,
    credentials: 'include',
    headers: requestHeaders,
    body: encodedBody
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} 请求失败: ${url}`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch (err) {
    throw new Error(`响应 JSON 解析失败 (${url}): ${err.message}`);
  }

  return payload;
}

/**
 * Summarize today's credited EXP items from Bilibili EXP log entries.
 */
function summarizeTodayExpLog(list = [], todayStr = formatBiliDate()) {
  const summary = {
    login: false,
    watch: false,
    share: false,
    coin: 0
  };
  if (!Array.isArray(list)) {
    return summary;
  }

  for (const entry of list) {
    if (!entry || typeof entry.time !== 'string' || !entry.time.startsWith(todayStr)) {
      continue;
    }
    const reason = String(entry.reason || '');
    const delta = Number(entry.delta || 0);
    if (reason.includes('登录')) {
      summary.login = true;
    } else if (reason.includes('观看') || reason.includes('播放')) {
      summary.watch = true;
    } else if (reason.includes('分享')) {
      summary.share = true;
    } else if (reason.includes('投币')) {
      summary.coin += Math.max(0, delta);
    }
  }

  return summary;
}

/**
 * Fetch current Bilibili login state, account info, and daily EXP reward progress.
 */
export async function fetchStatus(fetchFn) {
  const navRes = await biliRequest(fetchFn, `${API_BASE}/x/web-interface/nav`);
  if (navRes?.code !== 0 || !navRes?.data?.isLogin) {
    return {
      isLogin: false,
      user: null,
      reward: null,
      diagnostics: null
    };
  }

  const nav = navRes.data;
  const [rewardSettled, todayCoinSettled, logSettled] = await Promise.allSettled([
    biliRequest(fetchFn, `${API_BASE}/x/member/web/exp/reward`),
    biliRequest(fetchFn, `${API_BASE}/x/web-interface/coin/today/exp`),
    biliRequest(fetchFn, `${API_BASE}/x/member/web/exp/log`)
  ]);

  const rewardRes = rewardSettled.status === 'fulfilled' ? rewardSettled.value : null;
  const todayCoinRes = todayCoinSettled.status === 'fulfilled' ? todayCoinSettled.value : null;
  const logRes = logSettled.status === 'fulfilled' ? logSettled.value : null;

  const rewardData = rewardRes?.code === 0 ? rewardRes.data || {} : {};
  const todayCoinExp = todayCoinRes?.code === 0 ? Number(todayCoinRes.data || 0) : 0;
  const logList = logRes?.code === 0 ? logRes?.data?.list || [] : [];
  const logSummary = summarizeTodayExpLog(logList, formatBiliDate());

  const rewardCoinExp = Number(rewardData.coins ?? rewardData.coin ?? 0);
  const coinExp = Math.min(50, Math.max(rewardCoinExp, todayCoinExp, logSummary.coin));

  return {
    isLogin: true,
    user: {
      mid: nav.mid,
      uname: nav.uname || 'B站用户',
      face: nav.face || '',
      money: Number(nav.money ?? 0),
      levelInfo: nav.level_info || {}
    },
    reward: {
      login: Boolean(rewardData.login || logSummary.login),
      watch: Boolean(rewardData.watch || logSummary.watch),
      share: Boolean(rewardData.share || logSummary.share),
      coin: coinExp
    },
    diagnostics: {
      rewardCode: rewardRes ? rewardRes.code : -1,
      rewardMessage:
        rewardRes?.message ||
        (rewardSettled.status === 'rejected' ? rewardSettled.reason?.message : ''),
      logCode: logRes ? logRes.code : -1
    }
  };
}

/**
 * Actively trigger Bilibili web endpoints that credit the daily login EXP (+5).
 */
async function triggerDailyLogin(fetchFn, log) {
  const results = await Promise.allSettled([
    fetchFn('https://www.bilibili.com/', { method: 'GET', credentials: 'include' }).then((res) => ({
      ok: res.ok,
      status: res.status
    })),
    biliRequest(fetchFn, `${API_BASE}/x/web-interface/nav/stat`),
    biliRequest(fetchFn, `${API_BASE}/x/member/web/account`)
  ]);

  const homeOk = results[0].status === 'fulfilled' && results[0].value?.ok;
  const statCode = results[1].status === 'fulfilled' ? results[1].value?.code : null;
  const accountCode = results[2].status === 'fulfilled' ? results[2].value?.code : null;
  log(
    'info',
    `已尝试触发每日登录接口 (主页:${homeOk ? 'OK' : '异常'}, stat:${statCode ?? '异常'}, account:${accountCode ?? '异常'})`
  );
  return homeOk || statCode === 0 || accountCode === 0;
}

/**
 * Resolve candidate videos from custom BV IDs first, then popular videos.
 */
export async function getCandidateVideos(fetchFn, currentMid, customBvidsInput, log = () => {}) {
  const candidates = [];
  const seenAids = new Set();

  const addCandidate = (rawVideo, source) => {
    if (!rawVideo || !rawVideo.aid || !rawVideo.bvid || !rawVideo.cid) {
      return;
    }
    const aid = Number(rawVideo.aid);
    if (seenAids.has(aid)) {
      return;
    }
    seenAids.add(aid);
    candidates.push({
      aid,
      bvid: rawVideo.bvid,
      cid: Number(rawVideo.cid),
      title: rawVideo.title || rawVideo.bvid,
      copyright: Number(rawVideo.copyright ?? 1),
      ownerMid: rawVideo.owner?.mid ?? null,
      isSelf: currentMid !== null && currentMid !== undefined && rawVideo.owner?.mid === currentMid,
      source
    });
  };

  const customBvids = parseBvids(customBvidsInput);
  for (const bvid of customBvids) {
    try {
      const viewRes = await biliRequest(
        fetchFn,
        `${API_BASE}/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`
      );
      if (viewRes?.code === 0 && viewRes.data) {
        addCandidate(viewRes.data, 'custom');
      } else {
        log('warn', `自定义视频 ${bvid} 获取失败: ${viewRes?.message || viewRes?.code}`);
      }
    } catch (err) {
      log('warn', `自定义视频 ${bvid} 请求异常: ${err.message}`);
    }
  }

  try {
    const popularRes = await biliRequest(
      fetchFn,
      `${API_BASE}/x/web-interface/popular?ps=20&pn=1`
    );
    if (popularRes?.code === 0 && Array.isArray(popularRes?.data?.list)) {
      for (const item of popularRes.data.list) {
        addCandidate(item, 'popular');
      }
    } else {
      log('warn', `获取热门视频失败: ${popularRes?.message || popularRes?.code}`);
    }
  } catch (err) {
    log('warn', `获取热门视频异常: ${err.message}`);
  }

  return candidates;
}

/**
 * Run all enabled Bilibili daily EXP tasks once.
 */
export async function executeDailyTasks({
  fetchFn,
  getCsrfFn,
  sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  config: rawConfig = {},
  onLog = () => {}
}) {
  const config = { ...DEFAULT_CONFIG, ...rawConfig };
  const logs = [];
  const log = (level, message) => {
    const entry = {
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      level,
      message
    };
    logs.push(entry);
    onLog(entry);
  };

  log('info', '正在检查 B 站登录状态与今日经验进度...');
  const initialStatus = await fetchStatus(fetchFn);
  if (!initialStatus.isLogin) {
    const errorMsg = '未检测到 B 站登录状态，请先在浏览器中登录 bilibili.com。';
    log('error', errorMsg);
    return {
      ok: false,
      error: errorMsg,
      status: initialStatus,
      logs,
      summary: { didWriteAction: false, coinsTossed: 0 }
    };
  }

  const csrf = await getCsrfFn();
  if (!csrf) {
    const errorMsg = '未获取到 bili_jct Cookie，请刷新 B 站页面后重试。';
    log('error', errorMsg);
    return {
      ok: false,
      error: errorMsg,
      status: initialStatus,
      logs,
      summary: { didWriteAction: false, coinsTossed: 0 }
    };
  }

  const { user, reward, diagnostics } = initialStatus;
  log(
    'info',
    `账号 ${user.uname} (Lv.${user.levelInfo?.current_level ?? '?'}) | 硬币余额: ${user.money} | 今日投币经验: ${reward.coin}/50`
  );

  if (diagnostics && diagnostics.rewardCode !== 0) {
    log(
      'warn',
      `任务状态接口返回异常 (${diagnostics.rewardCode}): ${diagnostics.rewardMessage || '未知错误'}`
    );
  }

  let didWriteAction = false;
  let coinsTossed = 0;

  if (reward.login) {
    log('success', '每日登录任务 (+5 经验) 已完成。');
  } else {
    log('info', '每日登录任务尚未入账，正在主动触发登录活跃接口...');
    const triggered = await triggerDailyLogin(fetchFn, log);
    if (triggered) {
      didWriteAction = true;
    }
    await sleepFn(600);
    const afterLoginStatus = await fetchStatus(fetchFn).catch(() => null);
    if (afterLoginStatus?.reward?.login) {
      reward.login = true;
      log('success', '每日登录任务 (+5 经验) 已确认到账。');
    } else {
      log('warn', '每日登录经验暂未实时入账，建议打开并刷新一次 bilibili.com 首页（或等待跨日结算延迟）。');
    }
  }

  const targetCoins = Math.max(0, Math.min(5, Number(config.targetCoins) || 0));
  const reserveCoins = Math.max(0, Number(config.reserveCoins) || 0);
  const alreadyCoined = Math.floor(reward.coin / 10);
  const needWatch = Boolean(config.enableWatch && !reward.watch);
  const needShare = Boolean(config.enableShare && !reward.share);
  const needCoins = config.enableCoin ? Math.max(0, targetCoins - alreadyCoined) : 0;

  let candidates = [];
  if (needWatch || needShare || needCoins > 0) {
    candidates = await getCandidateVideos(fetchFn, user.mid, config.customBvids, log);
    if (candidates.length === 0) {
      const errorMsg = '未能获取到可用视频列表，请稍后重试或填写有效 BV 号。';
      log('error', errorMsg);
      return {
        ok: false,
        error: errorMsg,
        status: initialStatus,
        logs,
        summary: { didWriteAction, coinsTossed }
      };
    }
  }

  // 1. Watch video (+5 EXP)
  if (!config.enableWatch) {
    log('info', '已跳过观看视频任务（设置未启用）。');
  } else if (reward.watch) {
    log('success', '每日观看视频任务 (+5 经验) 已完成。');
  } else {
    const video = candidates[0];
    log('info', `正在上报观看视频心跳: ${video.bvid} (${video.title})`);
    try {
      const hbRes = await biliRequest(fetchFn, `${API_BASE}/x/click-interface/web/heartbeat`, {
        method: 'POST',
        body: {
          aid: video.aid,
          cid: video.cid,
          bvid: video.bvid,
          mid: user.mid,
          played_time: 15,
          real_played_time: 15,
          realtime: 15,
          start_ts: Math.floor(Date.now() / 1000) - 15,
          type: 3,
          dt: 2,
          play_type: 0,
          csrf
        }
      });

      if (hbRes?.code === 0) {
        didWriteAction = true;
        log('success', `观看心跳上报成功 (${video.bvid})，+5 经验。`);
      } else {
        log('warn', `心跳接口返回 ${hbRes?.code}: ${hbRes?.message || '未知错误'}，尝试历史记录接口回退...`);
        const histRes = await biliRequest(fetchFn, `${API_BASE}/x/v2/history/report`, {
          method: 'POST',
          body: {
            aid: video.aid,
            cid: video.cid,
            progress: 15,
            csrf
          }
        });
        if (histRes?.code === 0) {
          didWriteAction = true;
          log('success', `观看进度回退上报成功 (${video.bvid})，+5 经验。`);
        } else {
          log('error', `观看任务失败 (${histRes?.code}): ${histRes?.message || '未知错误'}`);
        }
      }
    } catch (err) {
      log('error', `观看任务请求异常: ${err.message}`);
    }
  }

  // 2. Share video (+5 EXP)
  if (!config.enableShare) {
    log('info', '已跳过分享视频任务（设置未启用）。');
  } else if (reward.share) {
    log('success', '每日分享视频任务 (+5 经验) 已完成。');
  } else {
    const sharePool = candidates.slice(0, 3);
    let shareApiCode0 = false;
    let shareCredited = false;
    let usedIndex = -1;

    for (let i = 0; i < sharePool.length; i++) {
      const video = sharePool[i];
      log('info', `正在执行分享视频任务 (${video.bvid}): ${video.title}`);
      try {
        const shareRes = await biliRequest(fetchFn, `${API_BASE}/x/web-interface/share/add`, {
          method: 'POST',
          body: {
            aid: video.aid,
            bvid: video.bvid,
            eab_x: 2,
            ramval: 0,
            source: 'web_normal',
            ga: 1,
            csrf
          }
        });
        if (shareRes?.code === 0) {
          didWriteAction = true;
          shareApiCode0 = true;
          usedIndex = i;
          break;
        }
        if (shareRes?.code === 71000) {
          log('warn', `视频 ${video.bvid} 今日已分享过 (71000)，尝试下一个视频...`);
          continue;
        }
        log('error', `分享接口返回失败 (${shareRes?.code}): ${shareRes?.message || '未知错误'}`);
        break;
      } catch (err) {
        log('error', `分享任务请求异常 (${video.bvid}): ${err.message}`);
        break;
      }
    }

    if (shareApiCode0) {
      await sleepFn(800);
      const afterShareStatus = await fetchStatus(fetchFn).catch(() => null);
      if (afterShareStatus?.reward?.share) {
        shareCredited = true;
        log('success', '分享视频成功并确认到账 (+5 经验)。');
      } else {
        const fallbackVideo = sharePool[usedIndex + 1] || sharePool[0];
        if (fallbackVideo) {
          log('info', `Web 端分享未立即到账，使用 pc_client_normal 再试一次 (${fallbackVideo.bvid})...`);
          try {
            const retryRes = await biliRequest(fetchFn, `${API_BASE}/x/web-interface/share/add`, {
              method: 'POST',
              body: {
                aid: fallbackVideo.aid,
                bvid: fallbackVideo.bvid,
                eab_x: 2,
                ramval: 0,
                source: 'pc_client_normal',
                ga: 1,
                csrf
              }
            });
            if (retryRes?.code === 0) {
              await sleepFn(800);
              const retryStatus = await fetchStatus(fetchFn).catch(() => null);
              if (retryStatus?.reward?.share) {
                shareCredited = true;
                log('success', '分享视频成功并确认到账 (+5 经验)。');
              }
            } else {
              log('warn', `备用分享参数返回 (${retryRes?.code}): ${retryRes?.message || '未知错误'}`);
            }
          } catch (err) {
            log('warn', `备用分享请求异常: ${err.message}`);
          }
        }
      }

      if (!shareCredited) {
        log(
          'warn',
          '分享接口已返回成功 (code: 0)，但 B 站经验状态仍显示未到账（B 站当前常要求在手机 App 端或视频页实际触发分享才发放 +5 经验）。'
        );
      }
    }
  }

  // 3. Coin toss (+10 EXP/coin, up to 50 EXP/day)
  if (!config.enableCoin) {
    log('info', '已跳过每日投币任务（设置未启用）。');
  } else if (needCoins <= 0) {
    log('success', `今日已投 ${alreadyCoined} 枚硬币（目标 ${targetCoins} 枚），无需继续投币。`);
  } else {
    const availableCoins = Math.max(0, Math.floor(user.money) - reserveCoins);
    let remainingToToss = Math.min(needCoins, availableCoins);

    if (remainingToToss <= 0) {
      log(
        'warn',
        `硬币不足（当前 ${user.money}，保留 ${reserveCoins}，可用 ${availableCoins}），跳过投币。`
      );
    } else {
      log('info', `准备投币 ${remainingToToss} 枚（目标 ${targetCoins} 枚，今日已投 ${alreadyCoined} 枚）。`);
      const coinCandidates = candidates.filter((v) => !v.isSelf);
      if (coinCandidates.length === 0) {
        log('warn', '候选视频均为本人投稿，无法向自己的稿件投币。');
      }

      outer: for (const video of coinCandidates) {
        if (remainingToToss <= 0) {
          break;
        }

        let existingCoins = 0;
        try {
          const checkRes = await biliRequest(
            fetchFn,
            `${API_BASE}/x/web-interface/archive/coins?aid=${video.aid}`
          );
          if (checkRes?.code === 0) {
            existingCoins = Number(checkRes?.data?.multiply ?? 0);
          }
        } catch (err) {
          log('warn', `查询稿件 ${video.bvid} 已投币数失败: ${err.message}`);
        }

        const maxPerVideo = video.copyright === 2 ? 1 : 2;
        const canGive = Math.min(maxPerVideo - existingCoins, remainingToToss);
        if (canGive <= 0) {
          continue;
        }

        for (let step = 0; step < canGive; step++) {
          if (remainingToToss <= 0) {
            break outer;
          }

          let retried = false;
          while (true) {
            try {
              const coinRes = await biliRequest(fetchFn, `${API_BASE}/x/web-interface/coin/add`, {
                method: 'POST',
                body: {
                  aid: video.aid,
                  multiply: 1,
                  select_like: config.coinWithLike ? 1 : 0,
                  cross_domain: 'true',
                  csrf
                }
              });

              if (coinRes?.code === 0) {
                didWriteAction = true;
                coinsTossed += 1;
                remainingToToss -= 1;
                log('success', `向 ${video.bvid} 投币 1 枚成功 (+10 经验)。`);
                if (remainingToToss > 0) {
                  await sleepFn(1000);
                }
                break;
              }

              if (coinRes?.code === 34004 && !retried) {
                retried = true;
                log('warn', `投币触发频率限制 (34004)，等待 1.5 秒后重试...`);
                await sleepFn(1500);
                continue;
              }

              if (coinRes?.code === 34005) {
                log('warn', `稿件 ${video.bvid} 已达投币上限 (34005)，切换下一个视频。`);
                break;
              }

              if (coinRes?.code === -104) {
                log('error', '硬币余额不足 (-104)，终止投币。');
                break outer;
              }

              log('warn', `向 ${video.bvid} 投币失败 (${coinRes?.code}): ${coinRes?.message || '未知错误'}`);
              break;
            } catch (err) {
              log('error', `投币请求异常 (${video.bvid}): ${err.message}`);
              break;
            }
          }
        }
      }
    }
  }

  if (didWriteAction) {
    await sleepFn(800);
  }

  const finalStatus = await fetchStatus(fetchFn).catch(() => initialStatus);
  if (finalStatus.isLogin && finalStatus.reward) {
    const stats = computeLevelStats(finalStatus.user.levelInfo, finalStatus.reward, config);
    log('info', `同步最新状态完成：今日已获 ${stats.todayEarnedExp}/${stats.todayMaxExp} 经验。`);
  }

  return {
    ok: true,
    status: finalStatus,
    logs,
    summary: {
      didWriteAction,
      coinsTossed
    }
  };
}
