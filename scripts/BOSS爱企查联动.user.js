// ==UserScript==
// @name         BOSS+爱企查 联动抓取
// @namespace    boss-aiqicha-linked
// @version      2.0
// @description  BOSS抓职位 + 一键去爱企查查该公司电话 + 自动写回 + 合并导出JSON。一个脚本管两个网站。
// @match        *://*.zhipin.com/*
// @match        *://*.aiqicha.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_openInTab
// ==/UserScript==

(function () {
    'use strict';

    // ========== 跨网站共享的数据 (靠GM存储, 两个网站都能读写) ==========
    // 结构: { 公司名: { 公司名, 职位列表:[...], 电话:'' } }
    function 读全部() {
        try { return JSON.parse(GM_getValue('联动数据', '{}')); }
        catch (e) { return {}; }
    }
    function 存全部(d) { GM_setValue('联动数据', JSON.stringify(d)); }

    const 是BOSS = location.hostname.indexOf('zhipin') >= 0;
    const 是爱企查 = location.hostname.indexOf('aiqicha') >= 0;

    // ============================================================
    //                    BOSS 部分
    // ============================================================
    function 取BOSS公司名() {
        const h1 = document.querySelector('h1');
        let 名 = h1 ? h1.innerText.trim() : '';
        return 名.replace(/招聘$/, '').trim() || '未知公司';
    }

    function BOSS抓本页() {
        const 公司名 = 取BOSS公司名();
        const 卡片们 = document.querySelectorAll('.job-card-box');
        if (卡片们.length === 0) { BOSS提示('⚠️ 没找到职位卡片, 确认在公司职位列表页?', true); return; }

        const data = 读全部();
        if (!data[公司名]) data[公司名] = { 公司名: 公司名, 电话: '', 职位列表: [] };
        const 已有 = new Set(data[公司名].职位列表.map(x => x.岗位名 + '|' + x.薪资));
        let 新增 = 0;
        卡片们.forEach(卡 => {
            const 岗位 = (卡.querySelector('.job-name')?.innerText || '').trim();
            const 薪资 = (卡.querySelector('.job-salary')?.innerText || '').trim();
            if (!岗位) return;
            const 标签文本 = (卡.querySelector('.tag-list')?.innerText || '').trim();
            const 标签项 = 标签文本.split(/[\n\/、\s]+/).map(s => s.trim()).filter(Boolean);
            let 经验 = '', 学历 = '';
            标签项.forEach(t => {
                if (/年|应届|经验|在校|实习/.test(t)) 经验 = t;
                else if (/本科|硕士|大专|博士|高中|初中|中专|学历/.test(t)) 学历 = t;
            });
            let 地址 = (卡.querySelector('.company-location')?.innerText || '').trim().replace(/\s+/g, '');
            const key = 岗位 + '|' + 薪资;
            if (!已有.has(key)) {
                data[公司名].职位列表.push({ 岗位名: 岗位, 薪资: 薪资, 经验: 经验, 学历: 学历, 地址: 地址, 技能: [], JD: '' });
                已有.add(key); 新增++;
            }
        });
        存全部(data);
        BOSS刷新();
        BOSS提示(`✅ 本页新增 ${新增} 个 (累计 ${data[公司名].职位列表.length} 个)`);
    }

    // 抓当前右侧详情区(点开某个岗位后)的 JD + 技能标签,按"岗位名+薪资"匹配写回
    function BOSS抓当前JD() {
        const 公司名 = 取BOSS公司名();
        const detail = document.querySelector('.job-detail-box');
        if (!detail) { BOSS提示('右侧没打开职位详情, 先点一下列表里某个岗位', true); return; }

        const 岗位 = (detail.querySelector('.job-name')?.innerText || '').trim();
        const 薪资 = (detail.querySelector('.job-salary')?.innerText || '').trim();
        if (!岗位) { BOSS提示('详情里没找到岗位名', true); return; }

        // 技能标签(详情页 .job-label-list > li)
        const 技能 = Array.from(detail.querySelectorAll('.job-label-list > li'))
            .map(li => li.innerText.trim()).filter(Boolean);

        // JD 文本: .desc-wrapper > p.desc, 剥掉反爬的 <style> 和 0 宽 / 隐藏 span
        const descP = detail.querySelector('.desc-wrapper > p.desc') || detail.querySelector('p.desc');
        let JD = '';
        if (descP) {
            // 临时清掉反爬节点, 再拿纯文本
            const 克隆 = descP.cloneNode(true);
            克隆.querySelectorAll('style').forEach(n => n.remove());
            克隆.querySelectorAll('span').forEach(n => {
                const t = n.innerText.replace(/\s+/g, '');
                if (t === '') n.remove();
            });
            JD = (克隆.innerText || '').replace(/[​-‍﻿]/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
        }

        const data = 读全部();
        if (!data[公司名]) data[公司名] = { 公司名: 公司名, 电话: '', 职位列表: [] };

        // 先按 岗位+薪资 精准匹配; 找不到再按 岗位名 兜底
        let 目标 = data[公司名].职位列表.find(x => x.岗位名 === 岗位 && (薪资 ? x.薪资 === 薪资 : true));
        if (!目标) 目标 = data[公司名].职位列表.find(x => x.岗位名 === 岗位);
        if (!目标) {
            目标 = { 岗位名: 岗位, 薪资: 薪资, 经验: '', 学历: '', 地址: '', 技能: [], JD: '' };
            data[公司名].职位列表.push(目标);
        }
        if (技能.length) 目标.技能 = 技能;
        if (JD) 目标.JD = JD;
        if (薪资 && !目标.薪资) 目标.薪资 = 薪资;

        存全部(data);
        BOSS刷新();
        BOSS提示(`✅ 已写回【${岗位}】 JD ${JD.length} 字, 技能 ${技能.length} 项`);
    }

    // 点"下一页": 等同于点击BOSS自己的下一页按钮 (油猴在真实页面里, 点击有效)
    function BOSS下一页() {
        const nb = document.querySelector('a[ka=page-next]');
        if (!nb) { BOSS提示('⚠️ 没找到下一页按钮', true); return; }
        if (nb.className.indexOf('disabled') >= 0) { BOSS提示('已经是最后一页了', true); return; }
        nb.click();
        BOSS提示('⬇️ 已翻到下一页, 等列表刷新后再点"抓本页"');
    }

    // 点"查电话": 记下当前公司, 打开爱企查搜索它
    function BOSS查电话() {
        const 公司名 = 取BOSS公司名();
        GM_setValue('当前查询公司', 公司名);
        const url = 'https://www.aiqicha.com/s?q=' + encodeURIComponent(公司名) + '&t=0';
        GM_openInTab(url, { active: true });
        BOSS提示(`🔍 已打开爱企查搜索【${公司名}】, 请在那边点进正确公司`);
    }

    function BOSS导出() {
        const 公司名 = 取BOSS公司名();
        const data = 读全部();
        if (!data[公司名] || data[公司名].职位列表.length === 0) { BOSS提示('⚠️ 还没抓到职位, 先点抓本页', true); return; }
        const 内容 = JSON.stringify(data[公司名], null, 2);
        const blob = new Blob([内容], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        const 日期 = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        a.download = 公司名.replace(/[\\/:*?"<>|]/g, '_') + '_' + 日期 + '.json';
        a.click(); URL.revokeObjectURL(a.href);
        BOSS提示(`📁 已导出 ${公司名}.json`);
    }

    function BOSS清空() {
        const 公司名 = 取BOSS公司名();
        if (!confirm(`确定清空【${公司名}】的全部数据(职位+电话)?`)) return;
        const data = 读全部(); delete data[公司名]; 存全部(data);
        BOSS刷新(); BOSS提示('已清空 ' + 公司名);
    }

    let BOSS统计, BOSS提示行;
    function 建BOSS面板() {
        const 面板 = document.createElement('div');
        面板.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:999999;width:250px;background:#fff;border:2px solid #00bebd;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.2);font:13px "Microsoft YaHei";color:#333;overflow:hidden;';
        面板.innerHTML = '<div style="background:#00bebd;color:#fff;padding:8px 12px;font-weight:bold;">BOSS+爱企查 联动</div>';
        const 身体 = document.createElement('div'); 身体.style.cssText = 'padding:10px 12px;';
        BOSS统计 = document.createElement('div'); BOSS统计.style.cssText = 'margin-bottom:8px;line-height:1.7;'; 身体.appendChild(BOSS统计);
        身体.appendChild(建钮('📥 抓本页', '#00bebd', BOSS抓本页));
        身体.appendChild(建钮('📄 抓当前详情JD', '#7c4dff', BOSS抓当前JD));
        身体.appendChild(建钮('⬇️ 下一页', '#00a96e', BOSS下一页));
        身体.appendChild(建钮('🔍 查电话(去爱企查)', '#ff8c00', BOSS查电话));
        身体.appendChild(建钮('📁 导出JSON', '#2b7cff', BOSS导出));
        身体.appendChild(建钮('🗑 清空当前公司', '#999', BOSS清空));
        BOSS提示行 = document.createElement('div'); BOSS提示行.style.cssText = 'margin-top:8px;font-size:12px;color:#00a000;min-height:16px;'; 身体.appendChild(BOSS提示行);
        面板.appendChild(身体); document.body.appendChild(面板); BOSS刷新();
    }
    function BOSS刷新() {
        const 公司名 = 取BOSS公司名(); const data = 读全部();
        const c = data[公司名] || {};
        const n = c.职位列表 ? c.职位列表.length : 0;
        const 有JD = c.职位列表 ? c.职位列表.filter(x => x.JD).length : 0;
        const 电话 = c.电话 || '(未查)';
        BOSS统计.innerHTML = `公司: <b>${公司名}</b><br>职位: <b style="color:#e60039">${n}</b> 个 (有JD: <b style="color:#7c4dff">${有JD}</b>)<br>电话: <b style="color:#2b7cff">${电话}</b>`;
    }
    function BOSS提示(t, 警) { BOSS提示行.style.color = 警 ? '#e60039' : '#00a000'; BOSS提示行.textContent = t; }

    // ============================================================
    //                    爱企查 部分
    // ============================================================
    // 从详情页抓电话
    function 爱企查抓电话() {
        let 电话 = '';
        document.querySelectorAll('.label').forEach(lab => {
            if (lab.innerText.indexOf('电话') >= 0 && lab.innerText.indexOf('管理') < 0) {
                const 数据 = lab.nextElementSibling;
                if (数据) {
                    const m = 数据.innerText.match(/1[3-9]\d{9}|0\d{2,3}-?\d{7,8}/);
                    if (m) 电话 = m[0];
                }
            }
        });
        return 电话;
    }

    let 爱企查提示行;
    function 建爱企查面板() {
        const 待查 = GM_getValue('当前查询公司', '');
        const 面板 = document.createElement('div');
        面板.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:999999;width:250px;background:#fff;border:2px solid #2b7cff;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.2);font:13px "Microsoft YaHei";color:#333;overflow:hidden;';
        面板.innerHTML = '<div style="background:#2b7cff;color:#fff;padding:8px 12px;font-weight:bold;">爱企查 抓电话</div>';
        const 身体 = document.createElement('div'); 身体.style.cssText = 'padding:10px 12px;line-height:1.7;';
        身体.innerHTML = `要写回的公司:<br><b>${待查 || '(无, 请先在BOSS点查电话)'}</b>`;
        const 按钮 = 建钮('📞 抓电话并写回', '#2b7cff', () => {
            const 电话 = 爱企查抓电话();
            const 公司名 = GM_getValue('当前查询公司', '');
            if (!公司名) { 爱企查提示('⚠️ 没有待写回公司, 请从BOSS点"查电话"进来', true); return; }
            if (!电话) { 爱企查提示('⚠️ 此页没抓到电话(确认在公司详情页?)', true); return; }
            const data = 读全部();
            if (!data[公司名]) data[公司名] = { 公司名: 公司名, 电话: '', 职位列表: [] };
            data[公司名].电话 = 电话; 存全部(data);
            爱企查提示(`✅ 已把 ${电话} 写回【${公司名}】, 回BOSS导出即可`);
        });
        身体.appendChild(按钮);
        爱企查提示行 = document.createElement('div'); 爱企查提示行.style.cssText = 'margin-top:8px;font-size:12px;color:#00a000;min-height:16px;'; 身体.appendChild(爱企查提示行);
        // 进详情页自动抓一次给个预览
        const 预览 = 爱企查抓电话();
        if (预览) 爱企查提示行.textContent = '本页电话: ' + 预览 + ' (点上面按钮写回)';
        面板.appendChild(身体); document.body.appendChild(面板);
    }
    function 爱企查提示(t, 警) { 爱企查提示行.style.color = 警 ? '#e60039' : '#00a000'; 爱企查提示行.textContent = t; }

    // ============================================================
    //                    公共
    // ============================================================
    function 建钮(文字, 颜色, 点击) {
        const b = document.createElement('button');
        b.textContent = 文字;
        b.style.cssText = `display:block;width:100%;margin:4px 0;padding:7px;border:none;border-radius:6px;background:${颜色};color:#fff;font-size:13px;cursor:pointer;`;
        b.onclick = 点击; return b;
    }

    // 启动
    setTimeout(() => {
        if (是BOSS) {
            建BOSS面板();
            setInterval(() => { if (BOSS统计) BOSS刷新(); }, 2000);
        } else if (是爱企查) {
            建爱企查面板();
        }
    }, 1500);
})();
