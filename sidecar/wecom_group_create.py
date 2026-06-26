# -*- coding: utf-8 -*-
# ============================================================
# 企微桌面自动化 — 模块④ 自动建群（独立脚本 + Electron sidecar 二合一）
# ------------------------------------------------------------
# 用法：
#   1) 独立跑：python wecom_group_create.py --config configs/group_create.example.json
#   2) 接 Electron：echo {...} | python wecom_group_create.py --stdin
#   3) 自检：python wecom_group_create.py --check-deps
#
# 元素信息：直接采用 企微建群元素详情.md 里的拾取结果（来自影刀）
# 元素定位：「可见文字」优先 + 开发名（uia-name）兜底；不依赖路径深度与 index
# 任一步拾取不到 → 立即停止 + stdout 打结构化错误
# ============================================================
from __future__ import annotations

import argparse
import ctypes
import json
import os
import random
import sys
import time
import traceback
from pathlib import Path
from typing import Any, Iterable, Optional


# ============================================================
# 1. uiautomation 导入（带详细诊断）
# ============================================================
def _import_uiautomation():
    try:
        import uiautomation as auto  # noqa: F401
        return auto
    except Exception as e:
        sys.stderr.write("=" * 60 + "\n")
        sys.stderr.write("uiautomation 导入失败\n")
        sys.stderr.write("=" * 60 + "\n")
        sys.stderr.write(f"当前 Python  : {sys.executable}\n")
        sys.stderr.write(f"Python 版本  : {sys.version}\n")
        sys.stderr.write(f"真实异常类型: {type(e).__name__}\n")
        sys.stderr.write(f"异常信息    : {e}\n")
        sys.stderr.write("\n--- 完整 traceback ---\n")
        traceback.print_exc(file=sys.stderr)
        sys.stderr.write("\n可能原因：\n")
        sys.stderr.write("  a) `python` 指向的不是安装 uiautomation 的那个解释器\n")
        sys.stderr.write("     → 用绝对路径或 `py -3.12 wecom_group_create.py ...`\n")
        sys.stderr.write("  b) uiautomation 装到了别的环境（pip vs pip3 / venv / conda）\n")
        sys.stderr.write("  c) Windows 不在 PATH / 不是 Windows\n")
        sys.stderr.write("=" * 60 + "\n")
        sys.exit(1)


auto = _import_uiautomation()


# ============================================================
# 2. 基础工具
# ============================================================
def log(msg: str) -> None:
    ts = time.strftime("%H:%M:%S")
    sys.stderr.write(f"[{ts}] {msg}\n")
    sys.stderr.flush()


def jitter(a: float = 1.0, b: float = 5.0) -> None:
    if b < a:
        a, b = b, a
    time.sleep(random.uniform(a, b))


def abort(step: int, msg: str, **extra: Any) -> None:
    payload = {"ok": False, "step": step, "error": msg}
    if extra:
        payload.update(extra)
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    sys.exit(2)


# ============================================================
# 3. 窗口激活（用 Win32 SetForegroundWindow，比 UIA 的 SetTopmost 更稳）
# ============================================================
def activate_window(hwnd: int) -> None:
    """强制把 hwnd 对应的窗口拉到前台，避免被遮挡时 UIA tree 不全。"""
    try:
        user32 = ctypes.windll.user32
        # 还原窗口（如果最小化）
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
            time.sleep(0.3)
        # 强制前台
        user32.SetForegroundWindow(hwnd)
        time.sleep(0.3)
        try:
            auto.ControlFromHandle(hwnd).SetFocus()
        except Exception:
            pass
    except Exception as e:
        log(f"激活窗口失败（继续）：{e}")


# ============================================================
# 4. 元素查找
# ============================================================
def find_wework_window(timeout: float = 15.0):
    """获取企微主窗口（class=WeWorkWindow / name=企业微信）。"""
    end = time.time() + timeout
    while time.time() < end:
        try:
            w = auto.WindowControl(searchDepth=1, ClassName="WeWorkWindow")
            if w.Exists(0.3):
                return w
        except Exception:
            pass
        try:
            w = auto.WindowControl(searchDepth=1, RegexName=".*企业微信.*")
            if w.Exists(0.3):
                return w
        except Exception:
            pass
        time.sleep(0.5)
    return None


def find_descendant(parent, *, names: Iterable[str],
                    automation_ids: Iterable[str] = (),
                    control_type: Optional[str] = None,
                    timeout: float = 5.0,
                    search_depth: int = 50) -> Optional[auto.Control]:
    """在 parent 下递归找 Name ∈ names 或 AutomationId ∈ automation_ids 的控件。"""
    names = list(names)
    automation_ids = list(automation_ids)
    end = time.time() + timeout
    while time.time() < end:
        for nm in names:
            try:
                if control_type:
                    cls = getattr(auto, control_type, None)
                    if cls is None:
                        continue
                    ctrl = cls(searchDepth=search_depth, Name=nm)
                else:
                    ctrl = parent.Control(searchDepth=search_depth, Name=nm)
                if ctrl and ctrl.Exists(0.2):
                    return ctrl
            except Exception:
                continue
        for aid in automation_ids:
            try:
                if control_type:
                    cls = getattr(auto, control_type, None)
                    if cls is None:
                        continue
                    ctrl = cls(searchDepth=search_depth, AutomationId=aid)
                else:
                    ctrl = parent.Control(searchDepth=search_depth, AutomationId=aid)
                if ctrl and ctrl.Exists(0.2):
                    return ctrl
            except Exception:
                continue
        time.sleep(0.3)
    return None


def find_in_window_by_class(class_name: str, timeout: float = 5.0):
    """按 class 找顶层窗口（用于弹窗）。"""
    end = time.time() + timeout
    while time.time() < end:
        try:
            w = auto.WindowControl(searchDepth=1, ClassName=class_name)
            if w.Exists(0.3):
                return w
        except Exception:
            pass
        time.sleep(0.2)
    return None


def safe_click(elem, step: int, desc: str) -> None:
    if elem is None or not elem.Exists(0.2):
        abort(step, f"无法定位『{desc}』，请检查 inspect 元素信息或当前页面状态")
    try:
        elem.Click(waitTime=0.3)
    except Exception as e:
        abort(step, f"点击『{desc}』失败：{e}")
    log(f"  ✓ 点击：{desc}")


def safe_input(elem, text: str, step: int, desc: str,
               clear_first: bool = True, press_enter: bool = False) -> None:
    if elem is None or not elem.Exists(0.2):
        abort(step, f"无法定位『{desc}』，无法输入")
    try:
        elem.Click(waitTime=0.2)
        if clear_first:
            elem.SendKeys("{Ctrl}a", waitTime=0.1)
            elem.SendKeys("{Delete}", waitTime=0.1)
        elem.SendKeys(text, waitTime=0.1)
        if press_enter:
            elem.SendKeys("{Enter}", waitTime=0.2)
    except Exception as e:
        abort(step, f"在『{desc}』输入失败：{e}")
    log(f"  ✓ 输入：{desc} (len={len(text)})")


def find_checkbox_near_text(popup, anchor_text: str, step: int) -> Optional[auto.Control]:
    """在『添加群聊成员』弹窗里：先按成员名文本定位条目，再向父/同层找 WCheckbox。"""
    anchor = find_descendant(popup, names=[anchor_text], timeout=3)
    if anchor is None:
        for c in popup.GetDescendants():
            try:
                t = c.Name or ""
                if anchor_text and anchor_text in t and len(t) <= len(anchor_text) + 8:
                    anchor = c
                    break
            except Exception:
                continue
    if anchor is None:
        return None

    try:
        if (anchor.Name or "") == "WCheckbox":
            return anchor
    except Exception:
        pass

    candidates = []
    try:
        parent = anchor.GetParentControl()
        if parent is not None:
            candidates.append(parent)
            for c in parent.GetChildren():
                candidates.append(c)
            for c in parent.GetChildren():
                for cc in c.GetChildren():
                    candidates.append(cc)
    except Exception:
        pass

    for c in candidates:
        try:
            if (c.Name or "") == "WCheckbox":
                return c
            if (c.ControlTypeName or "") in ("CheckBoxControl", "CheckBox"):
                return c
        except Exception:
            continue

    return find_descendant(popup, names=["WCheckbox"], timeout=2)


# ============================================================
# 5. 步骤函数（直接吃 企微建群元素详情.md 里的拾取结果）
# ============================================================
def step_2_click_workbench(win) -> None:
    log("步骤 2：点击工作台")
    jitter()
    item = find_descendant(win, names=["工作台", "Workbench"], automation_ids=["work_op"])
    safe_click(item, 2, "工作台 (work_op)")


def step_3_click_customer_groups(win) -> None:
    log("步骤 3：点击客户群")
    jitter()
    item = find_descendant(win, names=["客户群"])
    safe_click(item, 3, "客户群")


def step_4_click_create_group(win) -> None:
    log("步骤 4：点击创建客户群")
    jitter()
    item = find_descendant(win, names=["创建客户群", "创建客户群按钮"], automation_ids=["create_group_text"])
    safe_click(item, 4, "创建客户群 (create_group_text)")


def step_5_set_group_name(win, group_name: str) -> None:
    log(f"步骤 5：设置群名 = {group_name!r}")
    jitter()
    title = find_descendant(win, names=["群聊名称"], automation_ids=["title_name"], control_type="EditControl")
    if title is None:
        title = find_descendant(win, names=["群聊名称"], automation_ids=["title_name"])
    safe_input(title, group_name, 5, "群聊名称 (title_name)")


def step_6_7_invite_members(win, members: list) -> None:
    log("步骤 6：点击添加群成员")
    jitter()
    add_btn = find_descendant(win, names=["添加群成员"], automation_ids=["add_user_button", "add_user"])
    safe_click(add_btn, 6, "添加群成员 (add_user_button)")

    log(f"步骤 7：依次勾选 {len(members)} 个成员")
    popup = find_in_window_by_class("weWorkSelectUser", timeout=8)
    if popup is None:
        abort(7, "打开『添加群聊成员』弹窗失败（class=weWorkSelectUser）")

    search = find_descendant(popup, names=[], control_type="EditControl", timeout=5)
    if search is None:
        for ctrl in popup.GetChildren():
            try:
                if (ctrl.ControlTypeName or "") in ("EditControl", "DocumentControl", "TextControl"):
                    search = ctrl
                    break
            except Exception:
                continue
    if search is None:
        abort(7, "找不到搜索框（EditControl）")

    for i, m in enumerate(members, 1):
        jitter()
        try:
            search.Click(waitTime=0.2)
            search.SendKeys("{Ctrl}a", waitTime=0.1)
            search.SendKeys("{Delete}", waitTime=0.1)
            search.SendKeys(m, waitTime=0.3)
        except Exception as e:
            abort(7, f"在搜索框输入『{m}』失败：{e}", member=m)
        time.sleep(0.8)

        cb = find_checkbox_near_text(popup, anchor_text=m, step=7)
        if cb is None:
            abort(7, f"搜索『{m}』后未找到勾选框", member=m)
        try:
            cb.Click(waitTime=0.2)
        except Exception as e:
            abort(7, f"点击『{m}』的勾选框失败：{e}", member=m)
        log(f"  ✓ [{i}/{len(members)}] 已勾选：{m}")

    jitter()
    ok = find_descendant(popup, names=["确定", "OK"], automation_ids=["okbtn"])
    safe_click(ok, 7, "确定 (okbtn)")


def step_8_open_chat_info(win) -> None:
    log("步骤 8：点击聊天信息···按钮")
    jitter()
    btn = find_descendant(win, names=["聊天信息", "···", "群聊信息"], automation_ids=["group_talk_info_button"])
    safe_click(btn, 8, "聊天信息 (group_talk_info_button)")


def step_9_open_announcement(win) -> None:
    log("步骤 9：点击群公告")
    jitter()
    btn = find_descendant(win, names=["群公告", "公告"], automation_ids=["group_talk_main_title", "group_talk_main_title_hori"])
    safe_click(btn, 9, "群公告 (group_talk_main_title)")


def step_10_publish_announcement(win, content: str) -> None:
    log("步骤 10：填写并发布群公告")
    jitter()
    popup = find_in_window_by_class("ConversationNoticeWindow", timeout=8)
    if popup is None:
        abort(10, "打开『群公告』弹窗失败（class=ConversationNoticeWindow）")

    edit = find_descendant(popup, automation_ids=["notice_content_edit"], control_type="EditControl")
    if edit is None:
        edit = find_descendant(popup, automation_ids=["notice_content_edit"], control_type="DocumentControl")
    if edit is None:
        edit = find_descendant(popup, automation_ids=["notice_content_edit"])
    safe_input(edit, content, 10, "公告输入框 (notice_content_edit)")

    jitter()
    pub = find_descendant(popup, names=["发布", "确认发布"], automation_ids=["notice_public"])
    safe_click(pub, 10, "发布 (notice_public)")


def step_11_send_messages(win, messages: list) -> None:
    log(f"步骤 11：发送 {len(messages)} 条消息")
    for i, msg in enumerate(messages, 1):
        jitter()
        edit = find_descendant(win, automation_ids=["send_rich_edit"], control_type="EditControl")
        if edit is None:
            edit = find_descendant(win, automation_ids=["send_rich_edit"], control_type="DocumentControl")
        if edit is None:
            edit = find_descendant(win, automation_ids=["send_rich_edit"])
        if edit is None:
            abort(11, "找不到消息输入框 (send_rich_edit)")
        try:
            edit.Click(waitTime=0.2)
            edit.SendKeys("{Ctrl}a", waitTime=0.1)
            edit.SendKeys("{Delete}", waitTime=0.1)
            edit.SendKeys(msg, waitTime=0.1)
            edit.SendKeys("{Enter}", waitTime=0.3)
        except Exception as e:
            abort(11, f"发送第 {i} 条消息失败：{e}")
        log(f"  ✓ [{i}/{len(messages)}] 已发送")


def _pin_message_by_text(win, anchor_text: str, label: str) -> None:
    log(f"  → 定位消息（{label}）：特征 = {anchor_text[:18]!r}…")
    chatlist = find_descendant(win, automation_ids=["chatlist"])
    if chatlist is None:
        abort(12, f"找不到 chatlist 容器（{label}）")

    target_item = None
    try:
        for item in chatlist.GetChildren():
            try:
                haystacks = [item.Name or "", item.GetWindowText() or ""]
                for d in item.GetDescendants():
                    try:
                        haystacks.append(d.Name or "")
                        haystacks.append(d.GetWindowText() or "")
                    except Exception:
                        continue
                if any(anchor_text in s for s in haystacks if s):
                    target_item = item
                    break
            except Exception:
                continue
    except Exception:
        pass

    if target_item is None:
        abort(12, f"找不到含特征『{anchor_text[:18]}…』的消息（{label}）")

    try:
        target_item.RightClick(waitTime=0.5)
    except Exception as e:
        abort(12, f"右键消息（{label}）失败：{e}")

    menu = find_in_window_by_class("DuiMenuWnd", timeout=5)
    if menu is None:
        abort(13, f"右键菜单未弹出（{label}）")

    pin = find_descendant(menu, names=["置顶", "Pin"], automation_ids=["item_text"])
    if pin is None:
        for it in menu.GetDescendants():
            try:
                t = (it.Name or "") + (it.GetWindowText() or "")
                if "置顶" in t:
                    pin = it
                    break
            except Exception:
                continue
    if pin is None:
        abort(13, f"找不到『置顶』菜单项（{label}）")
    try:
        pin.Click(waitTime=0.4)
    except Exception as e:
        abort(13, f"点击『置顶』失败（{label}）：{e}")
    log(f"  ✓ 已置顶（{label}）")


def _pick_anchor(text: str) -> str:
    text = (text or "").strip()
    if not text:
        return ""
    parts = [p.strip() for p in text.splitlines() if p.strip()]
    if not parts:
        parts = [text]
    cand = max(parts, key=len)
    if len(cand) > 28:
        cand = cand[:28]
    return cand


def step_12_13_pin_messages(win, messages: list, announcement: str) -> None:
    log("步骤 12-13：定位并置顶 3 条消息（按消息文本特征）")
    a_anchor = _pick_anchor(announcement)
    m1_anchor = _pick_anchor(messages[0]) if len(messages) > 0 else None
    m2_anchor = _pick_anchor(messages[1]) if len(messages) > 1 else None

    for label, anchor in [("公告", a_anchor), ("消息1", m1_anchor), ("消息2", m2_anchor)]:
        if anchor is None:
            continue
        jitter()
        _pin_message_by_text(win, anchor_text=anchor, label=label)


def step_14_back_to_template(win) -> None:
    log("步骤 14：返回工作台 → 客户群 → 群模板")
    jitter()
    wb = find_descendant(win, names=["工作台", "Workbench"], automation_ids=["work_op"])
    safe_click(wb, 14, "工作台 (work_op)")
    jitter()
    cg = find_descendant(win, names=["客户群"])
    safe_click(cg, 14, "客户群")
    jitter()
    tpl = find_descendant(win, names=["群模板"], automation_ids=["room_template_button"])
    safe_click(tpl, 14, "群模板 (room_template_button)")


# ============================================================
# 6. 主流程
# ============================================================
def run(cfg: dict) -> dict:
    log("== 模块④ 企微自动建群 开始 ==")
    win = find_wework_window()
    if win is None:
        abort(1, "找不到企微窗口（class=WeWorkWindow / name=企业微信），请先启动并登录")

    # 强制激活窗口（Win32 SetForegroundWindow，不依赖 UIA）
    try:
        hwnd = win.NativeWindowHandle
    except Exception:
        try:
            hwnd = win.GetWindowHandle()
        except Exception:
            hwnd = 0
    if hwnd:
        activate_window(hwnd)
    time.sleep(1.0)

    step_2_click_workbench(win)
    step_3_click_customer_groups(win)
    step_4_click_create_group(win)
    step_5_set_group_name(win, cfg["group_name"])
    step_6_7_invite_members(win, cfg["members"])
    step_8_open_chat_info(win)
    step_9_open_announcement(win)
    step_10_publish_announcement(win, cfg["announcement"])
    step_11_send_messages(win, cfg["messages"])
    step_12_13_pin_messages(win, cfg["messages"], cfg["announcement"])
    step_14_back_to_template(win)

    return {
        "ok": True,
        "group_name": cfg["group_name"],
        "members_added": len(cfg["members"]),
        "messages_sent": len(cfg["messages"]),
        "messages_pinned": 3,
    }


# ============================================================
# 7. 配置加载 / 入口
# ============================================================
def load_config(args) -> dict:
    if args.stdin:
        return json.loads(sys.stdin.read() or "{}")
    if args.config:
        with open(args.config, "r", encoding="utf-8") as f:
            return json.load(f)
    default = Path(__file__).parent / "configs" / "group_create.example.json"
    if default.exists():
        with open(default, "r", encoding="utf-8") as f:
            return json.load(f)
    abort(0, "请通过 --config 指定配置文件，或 --stdin 传入 JSON")


def main() -> None:
    parser = argparse.ArgumentParser(description="企微自动建群（模块④）")
    parser.add_argument("--config", help="JSON 配置文件路径")
    parser.add_argument("--stdin", action="store_true", help="从 stdin 读 JSON（Electron 模式）")
    parser.add_argument("--check-deps", action="store_true", help="自检：打印 Python / uiautomation 信息")
    args = parser.parse_args()

    if args.check_deps:
        print(json.dumps({
            "ok": True,
            "python": sys.executable,
            "python_version": sys.version,
            "uiautomation_module": auto.__file__ if hasattr(auto, "__file__") else "unknown",
        }, ensure_ascii=False, indent=2))
        return

    try:
        cfg = load_config(args)
    except FileNotFoundError as e:
        abort(0, f"配置文件不存在：{e}")
    except json.JSONDecodeError as e:
        abort(0, f"配置文件不是合法 JSON：{e}")
    except Exception as e:
        abort(0, f"加载配置失败：{e}")

    for k in ("group_name", "members", "announcement", "messages"):
        if k not in cfg:
            abort(0, f"配置缺少必填字段：{k}")

    result = run(cfg)
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
