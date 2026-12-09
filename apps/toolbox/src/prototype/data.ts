/** Static fixtures for the development prototype only. */
export type ToolKind = "app" | "script";
export type PreviewKind =
  | "csv"
  | "json"
  | "image"
  | "report"
  | "rename"
  | "focus"
  | "new"
  | "text"
  | "palette"
  | "unit"
  | "qr"
  | "expense"
  | "tasks";
export type ToolColor = "sage" | "lilac" | "peach" | "blue" | "sand" | "rose";
export interface ToolItem {
  id: string;
  name: string;
  description: string;
  kind: ToolKind;
  preview: PreviewKind;
  color: ToolColor;
  category: string;
  favorite: boolean;
  updated: string;
  date: number;
}

export const initialTools: ToolItem[] = [
  {
    id: "csv",
    name: "CSV 整理工作台",
    description: "合并、清洗、去重，快速整理表格。",
    kind: "app",
    preview: "csv",
    color: "sage",
    category: "数据处理",
    favorite: false,
    updated: "12 分钟前",
    date: 4,
  },
  {
    id: "image",
    name: "图片压缩",
    description: "批量压缩图片，保留清晰画质。",
    kind: "app",
    preview: "image",
    color: "peach",
    category: "图片工具",
    favorite: false,
    updated: "1 小时前",
    date: 3,
  },
  {
    id: "report",
    name: "每周工作小结",
    description: "整理工作记录，生成本周小结。",
    kind: "app",
    preview: "report",
    color: "blue",
    category: "效率办公",
    favorite: false,
    updated: "昨天",
    date: 2,
  },
  {
    id: "focus",
    name: "专注计时",
    description: "设定一段时间，专心完成一件事。",
    kind: "app",
    preview: "focus",
    color: "rose",
    category: "日常效率",
    favorite: false,
    updated: "昨天",
    date: 1,
  },
  {
    id: "text",
    name: "文本整理",
    description: "清理空行、多余空格和重复内容。",
    kind: "app",
    preview: "text",
    color: "sage",
    category: "文本处理",
    favorite: false,
    updated: "昨天",
    date: 1,
  },
  {
    id: "palette",
    name: "配色收藏夹",
    description: "保存常用颜色，快速复制色值。",
    kind: "app",
    preview: "palette",
    color: "lilac",
    category: "设计工具",
    favorite: false,
    updated: "昨天",
    date: 1,
  },
  {
    id: "json",
    name: "JSON 格式化",
    description: "校验数据结构，让内容更易阅读。",
    kind: "app",
    preview: "json",
    color: "blue",
    category: "开发辅助",
    favorite: false,
    updated: "2 天前",
    date: 1,
  },
  {
    id: "expense",
    name: "日常记账",
    description: "记录每一笔开销，查看本月收支。",
    kind: "app",
    preview: "expense",
    color: "rose",
    category: "生活日常",
    favorite: false,
    updated: "2 天前",
    date: 1,
  },
  {
    id: "qr",
    name: "二维码生成",
    description: "把链接或文字转换成二维码。",
    kind: "app",
    preview: "qr",
    color: "peach",
    category: "日常效率",
    favorite: false,
    updated: "3 天前",
    date: 1,
  },
  {
    id: "tasks",
    name: "今日待办",
    description: "列出今天的任务，逐一完成。",
    kind: "app",
    preview: "tasks",
    color: "sage",
    category: "效率办公",
    favorite: false,
    updated: "3 天前",
    date: 1,
  },
  {
    id: "unit",
    name: "单位换算",
    description: "快速换算长度、重量与温度。",
    kind: "app",
    preview: "unit",
    color: "sand",
    category: "日常效率",
    favorite: false,
    updated: "4 天前",
    date: 1,
  },
  {
    id: "rename",
    name: "批量重命名",
    description: "按统一规则整理文件名称。",
    kind: "app",
    preview: "rename",
    color: "lilac",
    category: "文件处理",
    favorite: false,
    updated: "4 天前",
    date: 1,
  },
];

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  images?: ImageAttachment[];
}
export interface ImageAttachment {
  name: string;
  url: string;
}
export const projectConversations: Record<string, ChatMessage[]> = {
  csv: [
    {
      id: "csv-u",
      role: "user",
      text: "做一个 CSV 整理应用，可以选择表格，按指定列去重，再下载整理好的文件。",
    },
    {
      id: "csv-a",
      role: "assistant",
      text: "应用包含文件选择、规则设置和结果预览。你可以在右侧查看界面，继续描述需要的调整。",
    },
  ],
};

export const versions = [
  {
    id: "v3",
    title: "发布界面优化",
    description: "更新页面布局和操作说明。",
    time: "今天 14:32",
  },
  {
    id: "v2",
    title: "发布流程优化",
    description: "简化操作步骤，补充结果预览。",
    time: "今天 14:18",
  },
  {
    id: "v1",
    title: "首次发布",
    description: "发布初始界面与基础布局。",
    time: "今天 14:06",
  },
];

export const sampleRows = [
  ["1001", "林小雨", "轻量帆布包", "¥ 129.00", "已完成"],
  ["1002", "陈一帆", "手冲咖啡杯", "¥ 89.00", "已完成"],
  ["1003", "周可可", "桌面收纳盒", "¥ 159.00", "已完成"],
  ["1004", "许明远", "日常笔记本", "¥ 39.00", "已完成"],
  ["1005", "苏小满", "木质书签", "¥ 29.00", "已完成"],
];
