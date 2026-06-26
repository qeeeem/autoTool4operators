// 临时回归测试：parseJobText
// 直接 node 跑：node --experimental-strip-types scripts/test-parse-jobtext.ts
import { parseJobText } from '../src/main/services/rewrite/prompts.ts'

const cases: { name: string; input: string; expectMinJobs: number; check?: (out: ReturnType<typeof parseJobText>) => string | null }[] = [
  {
    name: '无标签（运营复制 BOSS）',
    input: `医疗器械体系工程师
8000-10000元/月
惠州市鲲鹏义齿有限公司
学历要求:大学本科招聘人数:1人
工作性质:全职 工作经验:1-3年
工作地区:惠州市惠城区
岗位描述
生物医学工程、医学、药学、材料、质量管理等相关专业
联系人 张秀丽
联系电话 18003037236`,
    expectMinJobs: 1,
    check: (out) => {
      const j = out[0]
      if (!j.job_name?.includes('医疗器械体系工程师')) return `job_name 错了：${j.job_name}`
      if (!j.salary?.includes('8000-10000')) return `salary 丢了：${j.salary}`
      if (!j.company?.includes('鲲鹏义齿')) return `company 丢了：${j.company}`
      if (!j.work_place?.includes('惠州市惠城区')) return `work_place 丢了：${j.work_place}`
      if (j.education !== '大学本科') return `education 错了：${j.education}`
      if (j.headcount !== '1人') return `headcount 丢了：${j.headcount}`
      if (j.job_type !== '全职') return `job_type 错了：${j.job_type}`
      if (j.experience !== '1-3年') return `experience 丢了：${j.experience}`
      if (!j.description?.includes('生物医学工程')) return `description 丢了：${j.description}`
      if (j.contact_name !== '张秀丽') return `contact_name 错了：${j.contact_name}`
      if (j.contact_phone !== '18003037236') return `contact_phone 错了：${j.contact_phone}`
      return null
    }
  },
  {
    name: '完整标签版（应继续 work）',
    input: `岗位名称：外贸业务员
公司：深圳市班那马科技有限公司
薪资：6000-12000元/月
工作地点：深圳市龙岗区
学历要求：大学专科
招聘人数：2 人
工作经验：1-3 年
岗位描述：负责公司外贸平台整体业务运营与客户开发
联系人：赖艳霞 15989380213`,
    expectMinJobs: 1,
    check: (out) => {
      const j = out[0]
      if (j.job_name !== '外贸业务员') return `job_name 错了：${j.job_name}`
      if (j.company !== '深圳市班那马科技有限公司') return `company 错了：${j.company}`
      if (j.city !== '深圳市') return `city 错了：${j.city}`
      if (j.contact_phone !== '15989380213') return `phone 错了：${j.contact_phone}`
      return null
    }
  },
  {
    name: '单行 | 分隔',
    input: '岗位名：烘焙学徒 | 薪资：4000-6000 | 城市：广州 | 备注：包吃包住',
    expectMinJobs: 1,
    check: (out) => {
      const j = out[0]
      if (j.job_name !== '烘焙学徒') return `job_name 错了：${j.job_name}`
      if (j.city !== '广州') return `city 错了：${j.city}`
      return null
    }
  },
  {
    name: '岗位描述独占一行（无尾冒号）',
    input: `岗位名称：仓库管理员
岗位描述
负责仓库日常出入库管理
负责库存盘点
联系人：赵六 13900139000`,
    expectMinJobs: 1,
    check: (out) => {
      const j = out[0]
      if (!j.description?.includes('出入库管理')) return `description 丢了：${j.description}`
      if (!j.description?.includes('库存盘点')) return `description 第二行丢了：${j.description}`
      if (j.contact_name !== '赵六') return `contact_name 错了：${j.contact_name}`
      return null
    }
  },
  {
    name: 'value 里粘连多个字段',
    input: `岗位名称:工程师
要求:本科 招聘人数:3人 经验:2年`,
    expectMinJobs: 1,
    check: (out) => {
      const j = out[0]
      if (j.headcount !== '3人') return `headcount 没拆出来：${j.headcount}`
      if (j.experience !== '2年') return `experience 没拆出来：${j.experience}`
      return null
    }
  },
  {
    name: '空字符串',
    input: '',
    expectMinJobs: 0
  },
  {
    name: '多段（--- 分隔）',
    input: `岗位名：快递员
薪资：5000-8000
城市：深圳

---
岗位名：客服
薪资：4500-6000
城市：广州`,
    expectMinJobs: 2,
    check: (out) => {
      if (out[0].job_name !== '快递员') return `段1 job_name：${out[0].job_name}`
      if (out[1].job_name !== '客服') return `段2 job_name：${out[1].job_name}`
      if (out[1].city !== '广州') return `段2 city：${out[1].city}`
      return null
    }
  },
  {
    name: '块首无标签，且首行是薪资',
    input: `5000-8000元/月
外卖配送员
深圳市福田区
联系人 王芳
电话 13900139001`,
    expectMinJobs: 1,
    check: (out) => {
      const j = out[0]
      if (j.salary !== '5000-8000元/月') return `salary 错了：${j.salary}`
      if (!j.job_name?.includes('外卖配送员')) return `job_name 丢了：${j.job_name}`
      if (!j.work_place?.includes('福田区')) return `work_place 丢了：${j.work_place}`
      if (j.contact_name !== '王芳') return `contact_name：${j.contact_name}`
      if (j.contact_phone !== '13900139001') return `contact_phone：${j.contact_phone}`
      return null
    }
  },
  {
    name: 'value 里电话号码 + 联系人姓名粘连',
    input: `岗位名称:运营专员
要求:本科 联系人:李四 13800138000`,
    expectMinJobs: 1,
    check: (out) => {
      const j = out[0]
      if (j.contact_name !== '李四') return `contact_name：${j.contact_name}`
      if (j.contact_phone !== '13800138000') return `contact_phone：${j.contact_phone}`
      return null
    }
  }
]

let pass = 0, fail = 0
for (const c of cases) {
  const out = parseJobText(c.input)
  if (out.length < c.expectMinJobs) {
    console.log(`❌ [${c.name}] 期望 ≥${c.expectMinJobs} 条，实际 ${out.length} 条`)
    console.log('   输出:', JSON.stringify(out, null, 2))
    fail++
    continue
  }
  const err = c.check?.(out)
  if (err) {
    console.log(`❌ [${c.name}] ${err}`)
    console.log('   输出:', JSON.stringify(out, null, 2))
    fail++
    continue
  }
  console.log(`✅ [${c.name}] 解析到 ${out.length} 条`)
  if (process.env.VERBOSE) console.log('   ', JSON.stringify(out[0]))
  pass++
}
console.log(`\n${pass} pass / ${fail} fail`)
process.exit(fail ? 1 : 0)