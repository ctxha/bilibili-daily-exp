#!/usr/bin/env python3
"""Zero-dependency Bilibili daily EXP automation script for Linux cron."""

from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None  # type: ignore[assignment]

API_BASE = "https://api.bilibili.com"
EXIT_CONFIG = 78
BVID_RE = re.compile(r"BV[0-9A-Za-z]{10}")
DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)


def parse_bool(value: str | None, default: bool) -> bool:
    if value is None or value == "":
        return default
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    return default


def parse_int(value: str | None, default: int) -> int:
    if value is None or value.strip() == "":
        return default
    try:
        return int(value.strip())
    except ValueError:
        return default


def parse_bvids(text: str) -> list[str]:
    """Extract unique valid BV IDs preserving order."""
    if not text:
        return []
    seen: set[str] = set()
    result: list[str] = []
    for match in BVID_RE.findall(text):
        if match not in seen:
            seen.add(match)
            result.append(match)
    return result


def format_bili_date(now: datetime | None = None) -> str:
    """Return YYYY-MM-DD in Bilibili server timezone (UTC+8)."""
    tz = timezone(timedelta(hours=8))
    dt = now.astimezone(tz) if now else datetime.now(tz)
    return dt.strftime("%Y-%m-%d")


def extract_cookie_value(cookie_header: str, name: str) -> str:
    """Extract a cookie value by name from a raw Cookie header string."""
    if not cookie_header:
        return ""
    for part in cookie_header.split(";"):
        piece = part.strip()
        if not piece or "=" not in piece:
            continue
        k, v = piece.split("=", 1)
        if k.strip() == name:
            return v.strip()
    return ""


def load_env_file(path: Path) -> dict[str, str]:
    """Parse a simple KEY=VALUE env file without external dependencies."""
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in {"'", '"'}:
            val = val[1:-1]
        if key:
            values[key] = val
    return values


@dataclass
class Config:
    cookie: str
    csrf: str
    enable_watch: bool = True
    enable_share: bool = True
    enable_coin: bool = True
    target_coins: int = 5
    reserve_coins: int = 0
    coin_with_like: bool = False
    custom_bvids: str = ""
    random_delay_max: int = 0
    notify_webhook_url: str = ""
    user_agent: str = DEFAULT_USER_AGENT


def load_config(config_path: str | None = None, environ: dict[str, str] | None = None) -> Config:
    """Load config from env file and process environment variables."""
    env_map = dict(os.environ if environ is None else environ)
    candidate_path: Path | None = None
    if config_path:
        candidate_path = Path(config_path)
    elif env_map.get("BILI_CONFIG"):
        candidate_path = Path(env_map["BILI_CONFIG"])
    else:
        default_file = Path(__file__).resolve().parent / "config.env"
        if default_file.is_file():
            candidate_path = default_file

    merged: dict[str, str] = {}
    if candidate_path is not None:
        merged.update(load_env_file(candidate_path))
    merged.update(env_map)

    raw_cookie = merged.get("BILI_COOKIE", "").strip()
    sessdata = merged.get("SESSDATA", "").strip()
    bili_jct = merged.get("BILI_JCT", "").strip()
    dedeuserid = merged.get("DEDEUSERID", "").strip()

    if raw_cookie:
        cookie = raw_cookie
        csrf = bili_jct or extract_cookie_value(raw_cookie, "bili_jct")
    else:
        parts = []
        if sessdata:
            parts.append(f"SESSDATA={sessdata}")
        if bili_jct:
            parts.append(f"bili_jct={bili_jct}")
        if dedeuserid:
            parts.append(f"DedeUserID={dedeuserid}")
        cookie = "; ".join(parts)
        csrf = bili_jct

    target_coins = max(0, min(5, parse_int(merged.get("TARGET_COINS"), 5)))
    reserve_coins = max(0, parse_int(merged.get("RESERVE_COINS"), 0))
    random_delay_max = max(0, parse_int(merged.get("RANDOM_DELAY_MAX"), 0))

    return Config(
        cookie=cookie,
        csrf=csrf,
        enable_watch=parse_bool(merged.get("ENABLE_WATCH"), True),
        enable_share=parse_bool(merged.get("ENABLE_SHARE"), True),
        enable_coin=parse_bool(merged.get("ENABLE_COIN"), True),
        target_coins=target_coins,
        reserve_coins=reserve_coins,
        coin_with_like=parse_bool(merged.get("COIN_WITH_LIKE"), False),
        custom_bvids=merged.get("CUSTOM_BVIDS", "").strip(),
        random_delay_max=random_delay_max,
        notify_webhook_url=merged.get("NOTIFY_WEBHOOK_URL", "").strip(),
        user_agent=merged.get("USER_AGENT", "").strip() or DEFAULT_USER_AGENT,
    )


def default_http_request(
    url: str,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    data: bytes | None = None,
    timeout: int = 15,
) -> tuple[int, str]:
    """Perform a direct HTTP request without proxy using Python standard library only."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, data=data, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)

    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read()
            if resp.headers.get("Content-Encoding", "").lower() == "gzip":
                raw = gzip.decompress(raw)
            return resp.status, raw.decode("utf-8", errors="replace")
    except urllib.error.HTTPError as err:
        raw = err.read()
        if err.headers and err.headers.get("Content-Encoding", "").lower() == "gzip":
            try:
                raw = gzip.decompress(raw)
            except Exception:
                pass
        return err.code, raw.decode("utf-8", errors="replace")


def compute_level_stats(level_info: dict[str, Any], reward: dict[str, Any]) -> dict[str, Any]:
    """Compute current level progress, today's earned EXP, and upgrade estimate."""
    current_level = int(level_info.get("current_level") or 0)
    current_exp = int(level_info.get("current_exp") or 0)
    raw_next = level_info.get("next_exp")

    is_max_level = current_level >= 6 or raw_next == "--"
    next_exp: int | None = None
    if not is_max_level:
        try:
            parsed = int(raw_next)
            if parsed > 0:
                next_exp = parsed
            else:
                is_max_level = True
        except (TypeError, ValueError):
            is_max_level = True

    coin_exp = max(0, min(50, int(reward.get("coin") or 0)))
    today_exp = (
        (5 if reward.get("login") else 0)
        + (5 if reward.get("watch") else 0)
        + (5 if reward.get("share") else 0)
        + coin_exp
    )
    today_max_exp = 65
    remaining_exp = 0 if is_max_level or next_exp is None else max(0, next_exp - current_exp)
    estimated_days_max = 0 if is_max_level else math.ceil(remaining_exp / today_max_exp)

    return {
        "current_level": current_level,
        "current_exp": current_exp,
        "next_exp": next_exp,
        "is_max_level": is_max_level,
        "today_exp": today_exp,
        "today_max_exp": today_max_exp,
        "remaining_exp": remaining_exp,
        "estimated_days_max": estimated_days_max,
    }


def summarize_today_exp_log(entries: list[dict[str, Any]], today_str: str) -> dict[str, Any]:
    summary = {"login": False, "watch": False, "share": False, "coin": 0}
    if not isinstance(entries, list):
        return summary
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        ts = str(entry.get("time") or "")
        if not ts.startswith(today_str):
            continue
        reason = str(entry.get("reason") or "")
        delta = int(entry.get("delta") or 0)
        if "登录" in reason:
            summary["login"] = True
        elif "观看" in reason or "播放" in reason:
            summary["watch"] = True
        elif "分享" in reason:
            summary["share"] = True
        elif "投币" in reason:
            summary["coin"] += max(0, delta)
    return summary


HttpFn = Callable[..., tuple[int, str]]
SleepFn = Callable[[float], None]
LogFn = Callable[[str, str], None]


def write_last_run_json(state_dir: Path | None, payload: dict[str, Any]) -> None:
    """Atomically persist run status to <state_dir>/last-run.json with 0600 permissions."""
    if state_dir is None:
        return
    state_dir.mkdir(parents=True, exist_ok=True)
    target = state_dir / "last-run.json"
    tmp_path = state_dir / f".last-run.{os.getpid()}.tmp"
    content = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    tmp_path.write_text(content, encoding="utf-8")
    try:
        os.chmod(tmp_path, 0o600)
    except OSError:
        pass
    os.replace(tmp_path, target)
    try:
        os.chmod(target, 0o600)
    except OSError:
        pass


class StateLock:
    """Advisory file lock on <state_dir>/run.lock when fcntl is available."""

    def __init__(self, state_dir: Path | None) -> None:
        self.state_dir = state_dir
        self._fp: Any = None

    def __enter__(self) -> StateLock:
        if self.state_dir is None or fcntl is None:
            return self
        self.state_dir.mkdir(parents=True, exist_ok=True)
        lock_path = self.state_dir / "run.lock"
        self._fp = lock_path.open("a+", encoding="utf-8")
        try:
            os.chmod(lock_path, 0o600)
        except OSError:
            pass
        fcntl.flock(self._fp.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return self

    def __exit__(self, *_exc: Any) -> None:
        if self._fp is not None:
            try:
                if fcntl is not None:
                    fcntl.flock(self._fp.fileno(), fcntl.LOCK_UN)
            finally:
                self._fp.close()
                self._fp = None


class BiliExpRunner:
    """Runs Bilibili daily EXP checks and tasks."""

    def __init__(
        self,
        config: Config,
        http_fn: HttpFn = default_http_request,
        sleep_fn: SleepFn = time.sleep,
        log_fn: LogFn | None = None,
        state_dir: str | Path | None = None,
    ) -> None:
        self.config = config
        self.http_fn = http_fn
        self.sleep_fn = sleep_fn
        self.logs: list[tuple[str, str]] = []
        self._custom_log_fn = log_fn
        self.state_dir = Path(state_dir) if state_dir else None

    def log(self, level: str, message: str) -> None:
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        line = f"[{now_str}] [{level.upper()}] {message}"
        self.logs.append((level, message))
        if self._custom_log_fn is not None:
            self._custom_log_fn(level, message)
        else:
            print(line)

    def _base_headers(self) -> dict[str, str]:
        return {
            "User-Agent": self.config.user_agent,
            "Referer": "https://www.bilibili.com/",
            "Origin": "https://www.bilibili.com",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "Cookie": self.config.cookie,
        }

    def bili_request(
        self,
        url: str,
        method: str = "GET",
        form: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        headers = self._base_headers()
        body: bytes | None = None
        if form is not None:
            clean = {k: str(v) for k, v in form.items() if v is not None}
            body = urllib.parse.urlencode(clean).encode("utf-8")
            headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"

        status, text = self.http_fn(url, method=method, headers=headers, data=body)
        if status < 200 or status >= 300:
            raise RuntimeError(f"HTTP {status} 请求失败: {url}")
        try:
            return json.loads(text)
        except json.JSONDecodeError as err:
            raise RuntimeError(f"JSON 解析失败 ({url}): {err}") from err

    def fetch_status(self) -> dict[str, Any]:
        nav_res = self.bili_request(f"{API_BASE}/x/web-interface/nav")
        nav_data = nav_res.get("data") or {}
        if nav_res.get("code") != 0 or not nav_data.get("isLogin"):
            return {
                "is_login": False,
                "user": None,
                "reward": None,
                "diagnostics": {"nav_code": nav_res.get("code"), "nav_message": nav_res.get("message", "")},
            }

        reward_res: dict[str, Any] | None = None
        reward_err = ""
        try:
            reward_res = self.bili_request(f"{API_BASE}/x/member/web/exp/reward")
        except Exception as err:
            reward_err = str(err)

        today_coin_res: dict[str, Any] | None = None
        try:
            today_coin_res = self.bili_request(f"{API_BASE}/x/web-interface/coin/today/exp")
        except Exception:
            pass

        log_res: dict[str, Any] | None = None
        try:
            log_res = self.bili_request(f"{API_BASE}/x/member/web/exp/log")
        except Exception:
            pass

        reward_data = reward_res.get("data") or {} if reward_res and reward_res.get("code") == 0 else {}
        today_coin_exp = (
            int(today_coin_res.get("data") or 0)
            if today_coin_res and today_coin_res.get("code") == 0
            else 0
        )
        log_list = (
            (log_res.get("data") or {}).get("list") or []
            if log_res and log_res.get("code") == 0
            else []
        )
        log_summary = summarize_today_exp_log(log_list, format_bili_date())

        reward_coin = int(reward_data.get("coins") if reward_data.get("coins") is not None else (reward_data.get("coin") or 0))
        coin_exp = min(50, max(reward_coin, today_coin_exp, int(log_summary["coin"])))

        return {
            "is_login": True,
            "user": {
                "mid": nav_data.get("mid"),
                "uname": nav_data.get("uname") or "B站用户",
                "money": float(nav_data.get("money") or 0),
                "level_info": nav_data.get("level_info") or {},
            },
            "reward": {
                "login": bool(reward_data.get("login") or log_summary["login"]),
                "watch": bool(reward_data.get("watch") or log_summary["watch"]),
                "share": bool(reward_data.get("share") or log_summary["share"]),
                "coin": coin_exp,
            },
            "diagnostics": {
                "reward_code": reward_res.get("code") if reward_res else -1,
                "reward_message": (reward_res or {}).get("message") or reward_err,
                "log_code": log_res.get("code") if log_res else -1,
            },
        }

    def trigger_daily_login(self) -> bool:
        home_ok = False
        try:
            status, _ = self.http_fn("https://www.bilibili.com/", method="GET", headers=self._base_headers(), data=None)
            home_ok = 200 <= status < 300
        except Exception:
            home_ok = False

        stat_code: int | None = None
        try:
            stat_code = self.bili_request(f"{API_BASE}/x/web-interface/nav/stat").get("code")
        except Exception:
            pass

        account_code: int | None = None
        try:
            account_code = self.bili_request(f"{API_BASE}/x/member/web/account").get("code")
        except Exception:
            pass

        self.log(
            "info",
            f"已尝试触发每日登录接口 (主页:{'OK' if home_ok else '异常'}, stat:{stat_code}, account:{account_code})",
        )
        return home_ok or stat_code == 0 or account_code == 0

    def get_candidate_videos(self, current_mid: Any) -> list[dict[str, Any]]:
        candidates: list[dict[str, Any]] = []
        seen_aids: set[int] = set()

        def add_candidate(raw: dict[str, Any] | None) -> None:
            if not raw or not raw.get("aid") or not raw.get("bvid") or not raw.get("cid"):
                return
            aid = int(raw["aid"])
            if aid in seen_aids:
                return
            seen_aids.add(aid)
            owner_mid = (raw.get("owner") or {}).get("mid")
            candidates.append(
                {
                    "aid": aid,
                    "bvid": raw["bvid"],
                    "cid": int(raw["cid"]),
                    "title": raw.get("title") or raw["bvid"],
                    "copyright": int(raw.get("copyright") or 1),
                    "is_self": current_mid is not None and owner_mid == current_mid,
                }
            )

        for bvid in parse_bvids(self.config.custom_bvids):
            try:
                view_res = self.bili_request(
                    f"{API_BASE}/x/web-interface/view?bvid={urllib.parse.quote(bvid)}"
                )
                if view_res.get("code") == 0 and view_res.get("data"):
                    add_candidate(view_res["data"])
                else:
                    self.log("warn", f"自定义视频 {bvid} 获取失败: {view_res.get('message') or view_res.get('code')}")
            except Exception as err:
                self.log("warn", f"自定义视频 {bvid} 请求异常: {err}")

        try:
            pop_res = self.bili_request(f"{API_BASE}/x/web-interface/popular?ps=20&pn=1")
            if pop_res.get("code") == 0:
                for item in (pop_res.get("data") or {}).get("list") or []:
                    add_candidate(item)
            else:
                self.log("warn", f"获取热门视频失败: {pop_res.get('message') or pop_res.get('code')}")
        except Exception as err:
            self.log("warn", f"获取热门视频异常: {err}")

        return candidates

    def send_notification(self, title: str, body: str) -> None:
        url = self.config.notify_webhook_url
        if not url:
            return
        text = f"{title}\n{body}"
        headers = {"User-Agent": self.config.user_agent}
        data: bytes

        if "open.feishu.cn" in url:
            headers["Content-Type"] = "application/json; charset=UTF-8"
            data = json.dumps({"msg_type": "text", "content": {"text": text}}, ensure_ascii=False).encode("utf-8")
        elif "oapi.dingtalk.com" in url or "qyapi.weixin.qq.com" in url:
            headers["Content-Type"] = "application/json; charset=UTF-8"
            data = json.dumps({"msgtype": "text", "text": {"content": text}}, ensure_ascii=False).encode("utf-8")
        elif "sctapi.ftqq.com" in url:
            headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"
            data = urllib.parse.urlencode({"title": title, "desp": body}).encode("utf-8")
        elif "api.day.app" in url:
            headers["Content-Type"] = "application/json; charset=UTF-8"
            data = json.dumps({"title": title, "body": body}, ensure_ascii=False).encode("utf-8")
        else:
            headers["Content-Type"] = "application/json; charset=UTF-8"
            data = json.dumps({"title": title, "text": text}, ensure_ascii=False).encode("utf-8")

        try:
            status, _ = self.http_fn(url, method="POST", headers=headers, data=data)
            if 200 <= status < 300:
                self.log("info", "Webhook 通知发送成功。")
            else:
                self.log("warn", f"Webhook 通知返回状态码 {status}。")
        except Exception as err:
            self.log("warn", f"Webhook 通知发送失败: {err}")

    def _persist_state(
        self,
        exit_code: int,
        status_only: bool,
        is_login: bool,
        user: dict[str, Any] | None = None,
        stats: dict[str, Any] | None = None,
        reward: dict[str, Any] | None = None,
        coins_tossed: int = 0,
        summary: str = "",
    ) -> None:
        payload = {
            "timestamp": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
            "exit_code": exit_code,
            "status_only": status_only,
            "is_login": is_login,
            "uname": (user or {}).get("uname"),
            "level": (stats or {}).get("current_level"),
            "money": (user or {}).get("money"),
            "today_exp": (stats or {}).get("today_exp"),
            "reward": reward,
            "coins_tossed": coins_tossed,
            "summary": summary,
            "logs": [{"level": lvl, "message": msg} for lvl, msg in self.logs],
        }
        write_last_run_json(self.state_dir, payload)

    def run(self, status_only: bool = False) -> int:
        try:
            with StateLock(self.state_dir):
                return self._run_locked(status_only=status_only)
        except BlockingIOError:
            msg = "检测到另一个任务实例正在运行，已跳过本次执行。"
            self.log("warn", msg)
            return 0

    def _run_locked(self, status_only: bool = False) -> int:
        if not self.config.cookie or not self.config.csrf:
            msg = "未配置有效 Cookie 或 bili_jct，请检查 config.env 或环境变量。"
            self.log("error", msg)
            if not status_only:
                self.send_notification("B站每日经验助手 - 配置异常", msg)
            self._persist_state(EXIT_CONFIG, status_only, is_login=False, summary=msg)
            return EXIT_CONFIG

        try:
            initial = self.fetch_status()
        except Exception as err:
            msg = f"获取 B 站账号状态失败: {err}"
            self.log("error", msg)
            if not status_only:
                self.send_notification("B站每日经验助手 - 网络异常", msg)
            self._persist_state(1, status_only, is_login=False, summary=msg)
            return 1

        if not initial.get("is_login"):
            msg = "Cookie 已失效或未登录，请重新从浏览器复制 SESSDATA 与 bili_jct。"
            self.log("error", msg)
            if not status_only:
                self.send_notification("B站每日经验助手 - 登录失效", msg)
            self._persist_state(EXIT_CONFIG, status_only, is_login=False, summary=msg)
            return EXIT_CONFIG

        user = initial["user"]
        reward = initial["reward"]
        diagnostics = initial.get("diagnostics") or {}
        stats = compute_level_stats(user["level_info"], reward)

        level_desc = (
            f"{stats['current_exp']} (Lv.6 已满级)"
            if stats["is_max_level"]
            else f"{stats['current_exp']}/{stats['next_exp']} (满额约 {stats['estimated_days_max']} 天升级)"
        )
        self.log(
            "info",
            f"账号 {user['uname']} (Lv.{stats['current_level']}) | 硬币: {user['money']} | 经验: {level_desc}",
        )
        self.log(
            "info",
            f"今日进度 {stats['today_exp']}/{stats['today_max_exp']} EXP | "
            f"登录:{'已完' if reward['login'] else '未完'} "
            f"观看:{'已完' if reward['watch'] else '未完'} "
            f"分享:{'已完' if reward['share'] else '未完'} "
            f"投币:{reward['coin']}/50",
        )

        if diagnostics.get("reward_code") not in (0, None):
            self.log(
                "warn",
                f"任务状态接口返回异常 ({diagnostics.get('reward_code')}): {diagnostics.get('reward_message')}",
            )

        if status_only:
            self._persist_state(0, True, is_login=True, user=user, stats=stats, reward=reward)
            return 0

        did_write = False
        coins_tossed = 0

        # 1. Daily login (+5)
        if reward["login"]:
            self.log("success", "每日登录任务 (+5 经验) 已完成。")
        else:
            self.log("info", "每日登录尚未入账，正在主动触发...")
            if self.trigger_daily_login():
                did_write = True
            self.sleep_fn(1.0)
            try:
                after_login = self.fetch_status()
                if after_login.get("reward", {}).get("login"):
                    reward["login"] = True
                    self.log("success", "每日登录任务 (+5 经验) 已确认到账。")
                else:
                    self.log("warn", "每日登录经验暂未实时入账，可能存在延迟或需要重新刷新 Cookie。")
            except Exception:
                self.log("warn", "复查每日登录状态失败。")

        already_coined = reward["coin"] // 10
        need_watch = self.config.enable_watch and not reward["watch"]
        need_share = self.config.enable_share and not reward["share"]
        need_coins = max(0, self.config.target_coins - already_coined) if self.config.enable_coin else 0

        candidates: list[dict[str, Any]] = []
        if need_watch or need_share or need_coins > 0:
            candidates = self.get_candidate_videos(user["mid"])
            if not candidates:
                msg = "未能获取到可用视频列表，请检查网络或填写 CUSTOM_BVIDS。"
                self.log("error", msg)
                self.send_notification("B站每日经验助手 - 执行失败", msg)
                self._persist_state(1, False, is_login=True, user=user, stats=stats, reward=reward, summary=msg)
                return 1

        # 2. Watch video (+5)
        if not self.config.enable_watch:
            self.log("info", "已跳过观看视频任务（配置关闭）。")
        elif reward["watch"]:
            self.log("success", "每日观看视频任务 (+5 经验) 已完成。")
        else:
            video = candidates[0]
            self.log("info", f"正在上报观看心跳: {video['bvid']} ({video['title']})")
            try:
                hb_res = self.bili_request(
                    f"{API_BASE}/x/click-interface/web/heartbeat",
                    method="POST",
                    form={
                        "aid": video["aid"],
                        "cid": video["cid"],
                        "bvid": video["bvid"],
                        "mid": user["mid"],
                        "played_time": 15,
                        "real_played_time": 15,
                        "realtime": 15,
                        "start_ts": int(time.time()) - 15,
                        "type": 3,
                        "dt": 2,
                        "play_type": 0,
                        "csrf": self.config.csrf,
                    },
                )
                if hb_res.get("code") == 0:
                    did_write = True
                    self.log("success", f"观看心跳上报成功 ({video['bvid']})，+5 经验。")
                else:
                    self.log(
                        "warn",
                        f"心跳接口返回 {hb_res.get('code')}: {hb_res.get('message')}，尝试历史接口回退...",
                    )
                    hist_res = self.bili_request(
                        f"{API_BASE}/x/v2/history/report",
                        method="POST",
                        form={
                            "aid": video["aid"],
                            "cid": video["cid"],
                            "progress": 15,
                            "csrf": self.config.csrf,
                        },
                    )
                    if hist_res.get("code") == 0:
                        did_write = True
                        self.log("success", f"观看进度回退上报成功 ({video['bvid']})，+5 经验。")
                    else:
                        self.log("error", f"观看任务失败 ({hist_res.get('code')}): {hist_res.get('message')}")
            except Exception as err:
                self.log("error", f"观看任务请求异常: {err}")

        # 3. Share video (+5)
        if not self.config.enable_share:
            self.log("info", "已跳过分享视频任务（配置关闭）。")
        elif reward["share"]:
            self.log("success", "每日分享视频任务 (+5 经验) 已完成。")
        else:
            share_pool = candidates[:3]
            share_code0 = False
            share_credited = False
            used_index = -1

            for idx, video in enumerate(share_pool):
                self.log("info", f"正在执行分享任务 ({video['bvid']}): {video['title']}")
                try:
                    share_res = self.bili_request(
                        f"{API_BASE}/x/web-interface/share/add",
                        method="POST",
                        form={
                            "aid": video["aid"],
                            "bvid": video["bvid"],
                            "eab_x": 2,
                            "ramval": 0,
                            "source": "web_normal",
                            "ga": 1,
                            "csrf": self.config.csrf,
                        },
                    )
                    if share_res.get("code") == 0:
                        did_write = True
                        share_code0 = True
                        used_index = idx
                        break
                    if share_res.get("code") == 71000:
                        self.log("warn", f"视频 {video['bvid']} 今日已分享过 (71000)，尝试下一个...")
                        continue
                    self.log("error", f"分享接口返回失败 ({share_res.get('code')}): {share_res.get('message')}")
                    break
                except Exception as err:
                    self.log("error", f"分享任务请求异常 ({video['bvid']}): {err}")
                    break

            if share_code0:
                self.sleep_fn(0.8)
                try:
                    after_share = self.fetch_status()
                    if after_share.get("reward", {}).get("share"):
                        share_credited = True
                        self.log("success", "分享视频成功并确认到账 (+5 经验)。")
                except Exception:
                    pass

                if not share_credited:
                    fallback_video = share_pool[used_index + 1] if used_index + 1 < len(share_pool) else share_pool[0]
                    self.log("info", f"Web 分享未立即到账，使用 pc_client_normal 再试 ({fallback_video['bvid']})...")
                    try:
                        retry_res = self.bili_request(
                            f"{API_BASE}/x/web-interface/share/add",
                            method="POST",
                            form={
                                "aid": fallback_video["aid"],
                                "bvid": fallback_video["bvid"],
                                "eab_x": 2,
                                "ramval": 0,
                                "source": "pc_client_normal",
                                "ga": 1,
                                "csrf": self.config.csrf,
                            },
                        )
                        if retry_res.get("code") == 0:
                            self.sleep_fn(0.8)
                            retry_status = self.fetch_status()
                            if retry_status.get("reward", {}).get("share"):
                                share_credited = True
                                self.log("success", "分享视频成功并确认到账 (+5 经验)。")
                    except Exception as err:
                        self.log("warn", f"备用分享请求异常: {err}")

                if not share_credited:
                    self.log(
                        "warn",
                        "分享接口已返回 code=0，但 B 站经验状态仍显示未到账（Web 端分享当前常不发放 +5 经验，属正常风控限制）。",
                    )

        # 4. Coin toss (+10/coin, up to 50/day)
        if not self.config.enable_coin:
            self.log("info", "已跳过每日投币任务（配置关闭）。")
        elif need_coins <= 0:
            self.log("success", f"今日已投 {already_coined} 枚硬币（目标 {self.config.target_coins} 枚），无需继续投币。")
        else:
            available = max(0, int(user["money"]) - self.config.reserve_coins)
            remaining = min(need_coins, available)
            if remaining <= 0:
                self.log(
                    "warn",
                    f"硬币不足（当前 {user['money']}，保留 {self.config.reserve_coins}，可用 {available}），跳过投币。",
                )
            else:
                self.log("info", f"准备投币 {remaining} 枚（目标 {self.config.target_coins} 枚，今日已投 {already_coined} 枚）。")
                coin_candidates = [v for v in candidates if not v["is_self"]]
                if not coin_candidates:
                    self.log("warn", "候选视频均为本人投稿，无法向自己的稿件投币。")

                stop_all = False
                for video in coin_candidates:
                    if remaining <= 0 or stop_all:
                        break
                    existing_coins = 0
                    try:
                        check_res = self.bili_request(
                            f"{API_BASE}/x/web-interface/archive/coins?aid={video['aid']}"
                        )
                        if check_res.get("code") == 0:
                            existing_coins = int((check_res.get("data") or {}).get("multiply") or 0)
                    except Exception as err:
                        self.log("warn", f"查询稿件 {video['bvid']} 已投币数失败: {err}")

                    max_per_video = 1 if video["copyright"] == 2 else 2
                    can_give = min(max_per_video - existing_coins, remaining)
                    if can_give <= 0:
                        continue

                    for _ in range(can_give):
                        if remaining <= 0 or stop_all:
                            break
                        retried = False
                        while True:
                            try:
                                coin_res = self.bili_request(
                                    f"{API_BASE}/x/web-interface/coin/add",
                                    method="POST",
                                    form={
                                        "aid": video["aid"],
                                        "multiply": 1,
                                        "select_like": 1 if self.config.coin_with_like else 0,
                                        "cross_domain": "true",
                                        "csrf": self.config.csrf,
                                    },
                                )
                                code = coin_res.get("code")
                                if code == 0:
                                    did_write = True
                                    coins_tossed += 1
                                    remaining -= 1
                                    self.log("success", f"向 {video['bvid']} 投币 1 枚成功 (+10 经验)。")
                                    if remaining > 0:
                                        self.sleep_fn(1.2)
                                    break
                                if code == 34004 and not retried:
                                    retried = True
                                    self.log("warn", "投币触发频率限制 (34004)，等待 1.5 秒后重试...")
                                    self.sleep_fn(1.5)
                                    continue
                                if code == 34005:
                                    self.log("warn", f"稿件 {video['bvid']} 已达投币上限 (34005)，切换下一个视频。")
                                    break
                                if code == -104:
                                    self.log("error", "硬币余额不足 (-104)，终止投币。")
                                    stop_all = True
                                    break
                                self.log("warn", f"向 {video['bvid']} 投币失败 ({code}): {coin_res.get('message')}")
                                break
                            except Exception as err:
                                self.log("error", f"投币请求异常 ({video['bvid']}): {err}")
                                break

        if did_write:
            self.sleep_fn(1.0)

        final_status = initial
        try:
            final_status = self.fetch_status()
        except Exception:
            pass

        final_user = final_status.get("user") or user
        final_reward = final_status.get("reward") or reward
        final_stats = compute_level_stats(final_user["level_info"], final_reward)
        summary = (
            f"账号: {final_user['uname']} (Lv.{final_stats['current_level']})\n"
            f"今日经验: {final_stats['today_exp']}/{final_stats['today_max_exp']} EXP "
            f"(登录:{'√' if final_reward['login'] else '×'} "
            f"观看:{'√' if final_reward['watch'] else '×'} "
            f"分享:{'√' if final_reward['share'] else '×'} "
            f"投币:{final_reward['coin']}/50)\n"
            f"本次投币: {coins_tossed} 枚 | 剩余硬币: {final_user['money']}"
        )
        self.log("info", "执行完成 -> " + summary.replace("\n", " | "))
        self._persist_state(
            0,
            False,
            is_login=True,
            user=final_user,
            stats=final_stats,
            reward=final_reward,
            coins_tossed=coins_tossed,
            summary=summary,
        )
        self.send_notification("B站每日经验助手 - 执行报告", summary)
        return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="B站每日经验自动化脚本（零依赖）")
    parser.add_argument("--config", help="config.env 配置文件路径")
    parser.add_argument("--state-dir", help="状态目录路径（存放 run.lock 与 last-run.json）")
    parser.add_argument("--status", action="store_true", help="仅查询当前账号与今日经验进度（不执行任务）")
    parser.add_argument("--no-delay", action="store_true", help="跳过 RANDOM_DELAY_MAX 随机等待")
    args = parser.parse_args(argv)

    config = load_config(args.config)
    if not args.status and not args.no_delay and config.random_delay_max > 0:
        delay = random.randint(0, config.random_delay_max)
        if delay > 0:
            print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] [INFO] 随机防风控延时 {delay} 秒...")
            time.sleep(delay)

    runner = BiliExpRunner(config, state_dir=args.state_dir)
    return runner.run(status_only=args.status)


if __name__ == "__main__":
    sys.exit(main())
