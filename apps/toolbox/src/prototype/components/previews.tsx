/** Interactive sample applications for the prototype. */
import { useState } from 'react';
import type { ReactNode } from 'react';
import * as Switch from '@radix-ui/react-switch';
import {
  ArrowDown, ArrowRight, Braces, Check, CheckCircle2, ChevronDown, Download, File,
  FileCheck2, FileImage, FileSpreadsheet, FolderOpen, Image as ImageIcon, Info,
  Pause, Play, Plus, RotateCcw, ShieldCheck, Sparkles, Upload, X
} from 'lucide-react';
import type { ToolItem } from '../data';
import { sampleRows } from '../data';
import { useUI } from '../store';
import { SelectControl } from './ui';

export function ToolPreview({ tool }: { tool: ToolItem }) {
  if (tool.preview === 'csv') return <CsvPreview />;
  if (tool.preview === 'json') return <JsonPreview />;
  if (tool.preview === 'image') return <ImagePreview />;
  if (tool.preview === 'report') return <ReportPreview />;
  if (tool.preview === 'rename') return <RenamePreview />;
  if (tool.preview === 'focus') return <FocusPreview />;
  if (tool.preview !== 'new') return <div className="demo-app"><AppHeading icon={<Sparkles size={22} />} title={tool.name} text={tool.description} /><div className="sample-app-placeholder"><span>应用界面示例</span><p>此应用用于展示应用墙的内容与排版，预览界面暂未展开。</p></div><AppFooter /></div>;
  return <NewPreview />;
}
function DemoTag() { return <span className="demo-tag"><span />示例界面</span>; }
function AppHeading({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return <header className="demo-app-heading"><div className="demo-app-icon">{icon}</div><DemoTag /><h2>{title}</h2><p>{text}</p></header>;
}
function AppFooter() { return <footer className="demo-app-footer"><span><ShieldCheck size={12} />文件由你掌握</span><span>Made with Flash <span className="footer-spark">✳</span></span></footer>; }
function CsvPreview() {
  const state = useUI();
  const [file, setFile] = useState(false);
  const [column, setColumn] = useState('order');
  const [keepEmpty, setKeepEmpty] = useState(true);
  const [selected, setSelected] = useState(['重复记录', '多余空格']);
  const complete = state.runState === 'complete';
  return <div className="demo-app csv-app">
    <AppHeading icon={<FileSpreadsheet size={22} />} title="把表格，整理得刚刚好。" text="简单三步，让杂乱的数据重新清晰起来。" />
    <div className="app-steps"><span className={file ? 'done' : 'active'}><i>{file ? <Check size={10} /> : '1'}</i>选择文件</span><b /><span className={file ? 'active' : ''}><i>2</i>设置规则</span><b /><span className={complete ? 'done' : ''}><i>{complete ? <Check size={10} /> : '3'}</i>预览结果</span></div>
    {!file ? <div className="file-dropzone"><span className="upload-art"><FileSpreadsheet size={25} strokeWidth={1.4} /><span><Plus size={10} /></span></span><strong>把 CSV 文件放在这里</strong><p>或者选择一个文件，开始整理</p><button className="app-primary" onClick={() => setFile(true)}><FolderOpen size={14} />选择文件</button><small>支持 .csv 文件，最大 20 MB</small><button className="sample-file-link" onClick={() => setFile(true)}>先用示例文件试试看<ArrowRight size={12} /></button></div>
      : <div className="chosen-file"><span className="chosen-file-icon"><FileSpreadsheet size={23} /></span><div><strong>销售明细_12月.csv<span>CSV</span></strong><small>2,846 条记录 · 8 列 · 248 KB</small></div><span className="file-valid"><CheckCircle2 size={14} />已就绪</span><button className="icon-button" aria-label="移除示例文件" onClick={() => { setFile(false); state.resetPreview(); }}><X size={14} /></button></div>}
    <section className="app-rule-card"><div className="app-section-title"><h3>整理规则</h3><span>按你的习惯来</span></div><div className="app-field-grid"><label><span>去重依据</span><SelectControl label="去重依据" value={column} onValueChange={setColumn} items={[{ value: 'order', label: '订单编号' }, { value: 'name', label: '客户姓名' }, { value: 'product', label: '商品名称' }]} /></label><div><span className="app-field-label">顺便整理</span><div className="cleanup-tags">{['重复记录', '多余空格'].map(value => <button className={selected.includes(value) ? 'selected' : ''} key={value} onClick={() => setSelected(values => values.includes(value) ? values.filter(item => item !== value) : [...values, value])}><span>{selected.includes(value) && <Check size={9} />}</span>{value}</button>)}</div></div></div><div className="app-toggle-row"><div><strong>保留空值</strong><span>不删除未填写的单元格</span></div><Switch.Root className="switch app-switch" checked={keepEmpty} onCheckedChange={setKeepEmpty} aria-label="保留空值"><Switch.Thumb /></Switch.Root></div></section>
    <div className="app-run-row"><span><ShieldCheck size={12} />原始列顺序不会改变</span><button className="app-primary" disabled={!file} onClick={state.runPreview}><Sparkles size={14} />{complete ? '重新整理' : '开始整理'}<ArrowRight size={14} /></button></div>
    {complete && <section className="app-result"><div className="app-section-title"><h3><CheckCircle2 size={16} />整理完成</h3><button className="app-export" onClick={() => state.showToast('导出按钮仅供界面审阅，不会下载文件。')}><Download size={13} />导出 CSV</button></div><div className="csv-stat-grid"><div><span>原始记录</span><strong>2,846</strong><small>条</small></div><div><span>去除重复</span><strong>128</strong><small>条</small></div><div><span>整理后保留</span><strong>2,718</strong><small>条</small></div></div><div className="sample-table-wrap"><table><thead><tr>{['订单编号', '客户姓名', '商品名称', '金额', '状态'].map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>{sampleRows.map(row => <tr key={row[0]}>{row.map((value, i) => <td key={i}>{i === 4 ? <span className="table-status">{value}</span> : value}</td>)}</tr>)}</tbody></table></div><div className="table-note">显示前 5 条记录<span>共 2,718 条</span></div></section>}
    <AppFooter />
  </div>;
}
function JsonPreview() {
  const state = useUI();
  const [input, setInput] = useState('{"name":"my-tool","version":1,"features":["simple","reusable"],"ready":true}');
  return <div className="demo-app json-app"><AppHeading icon={<Braces size={24} />} title="给数据，留一点秩序。" text="格式化、校验，让每一层结构清清楚楚。" /><div className="json-options"><span>缩进<small>2 个空格 <ChevronDown size={11} /></small></span><span><CheckCircle2 size={12} />自动校验</span></div><div className="json-workspace"><section><header><strong>输入文本</strong><button onClick={() => setInput('')} aria-label="清空示例 JSON"><X size={13} /></button></header><textarea aria-label="JSON 输入区域" value={input} onChange={event => setInput(event.target.value)} spellCheck={false} /><footer>{input.length} 字符</footer></section><section className="json-output"><header><strong>整理结果</strong><span>{state.runState === 'complete' ? 'JSON 有效' : '等待整理'}</span></header>{state.runState === 'complete' ? <pre><span>{'{\n'}</span><span className="json-key">  "name"</span>{': "my-tool",\n'}<span className="json-key">  "version"</span>{': 1,\n'}<span className="json-key">  "features"</span>{': [\n    "simple",\n    "reusable"\n  ],\n'}<span className="json-key">  "ready"</span>{': true\n}'}</pre> : <div className="json-empty"><Braces size={28} strokeWidth={1.2} /><p>清晰的结果，即将出现在这里</p></div>}<footer>UTF-8</footer></section></div><div className="app-run-row"><span>让复杂结构，更容易阅读</span><button className="app-primary" onClick={state.runPreview}><Play size={13} />运行脚本</button></div><AppFooter /></div>;
}
function ImagePreview() {
  const state = useUI();
  const [loaded, setLoaded] = useState(false);
  const [quality, setQuality] = useState('80%');
  return <div className="demo-app image-app"><AppHeading icon={<ImageIcon size={23} />} title="轻一点，也清晰一点。" text="给图片减减负，把清晰度留在刚刚好的地方。" /><button className="image-upload-zone" onClick={() => setLoaded(true)}><span><Upload size={24} /></span><strong>{loaded ? '再添加几张图片' : '选择你想压缩的图片'}</strong><small>JPG、PNG、WebP · 支持批量处理</small></button><div className="image-quality"><div><strong>画质与体积的平衡</strong><small>选择你喜欢的清晰程度</small></div><div>{['60%', '80%', '90%'].map(value => <button className={quality === value ? 'selected' : ''} key={value} onClick={() => setQuality(value)}>{value}</button>)}</div></div>
    {loaded && <div className="image-file-list">{['山间的一天.png', '窗边的阳光.jpg', '周末散步.png'].map((name, index) => <div key={name}><span className={`image-file-preview image-${index}`}><MiniLandscape /></span><span><strong>{name}</strong><small>{['1.8 MB', '2.4 MB', '960 KB'][index]}{state.runState === 'complete' && <><ArrowRight size={10} /><b>{['504 KB', '672 KB', '269 KB'][index]}</b></>}</small></span>{state.runState === 'complete' ? <span className="image-saving"><ArrowDown size={11} />72%</span> : <span className="image-pending">等待处理</span>}<button className="icon-button" aria-label={`移除 ${name}`} onClick={() => state.showToast('图片移除入口的界面预览。')}><X size={13} /></button></div>)}</div>}
    <div className="app-run-row"><span>{state.runState === 'complete' ? '轻装上阵，节省了 3.7 MB' : '你的图片，留在你的设备里'}</span><button className="app-primary" disabled={!loaded} onClick={() => state.runState === 'complete' ? state.showToast('下载入口仅作界面展示。') : state.runPreview()}>{state.runState === 'complete' ? <Download size={14} /> : <Sparkles size={14} />}{state.runState === 'complete' ? '下载全部图片' : '开始压缩'}</button></div><AppFooter /></div>;
}
function MiniLandscape() { return <svg viewBox="0 0 70 50"><rect width="70" height="50" fill="#e5e5d6" /><circle cx="53" cy="12" r="7" fill="#d6ae74" /><path d="M-3 50 24 13l34 37Z" fill="#77917f" /><path d="m20 50 31-27 25 27Z" fill="#b0bc98" /></svg>; }
function ReportPreview() {
  const state = useUI();
  const [notes, setNotes] = useState('完成了新版首页的交互设计\n和团队一起梳理了工具创建流程\n整理用户访谈笔记，收集了 8 个新想法\n下周计划：继续打磨细节，做一次小范围体验');
  return <div className="demo-app report-app"><AppHeading icon={<FileCheck2 size={22} />} title="这一周，值得好好记录。" text="不用费心组织语言，先记下做过的那些事。" /><div className="report-input"><label htmlFor="weekly-notes">这周都做了什么？</label><textarea id="weekly-notes" value={notes} onChange={event => setNotes(event.target.value)} rows={7} /><span>零散的记录也没关系，一件事写一行就好。</span></div><div className="app-run-row"><span>表达方式<small className="tone-badge">清晰 · 自然</small></span><button className="app-primary" onClick={state.runPreview}><Sparkles size={13} />整理成周报</button></div>{state.runState === 'complete' && <section className="generated-report"><span className="report-document-kicker">WEEKLY NOTES</span><h3>本周工作小结</h3><span className="report-document-date">12 月 7 日 — 12 月 11 日</span><hr /><h4>本周完成</h4><p>完成新版首页交互设计，与团队梳理工具创建流程，让关键操作更加清晰顺畅。</p><h4>观察与收获</h4><p>整理用户访谈记录，收集 8 个值得继续探索的新想法。</p><h4>下周计划</h4><p>继续打磨产品细节，并组织一次小范围体验。</p></section>}<AppFooter /></div>;
}
function RenamePreview() {
  const state = useUI();
  const [loaded, setLoaded] = useState(false);
  const [pattern, setPattern] = useState('灵感收集_{序号}');
  return <div className="demo-app rename-app"><AppHeading icon={<FolderOpen size={23} />} title="给文件，起一组好名字。" text="统一命名规则，告别一个一个手动修改。" /><div className="rename-import"><span><FolderOpen size={21} /><strong>{loaded ? '已选择 3 个示例文件' : '把要整理的文件放在这里'}</strong></span><button className="button secondary small" onClick={() => setLoaded(true)}><Plus size={13} />选择文件</button></div><div className="rename-rule"><label>命名规则<input value={pattern} onChange={event => setPattern(event.target.value)} aria-label="命名规则" /></label><p><Info size={12} />使用 {'{序号}'} 添加连续编号，原文件扩展名会保留。</p></div><div className="rename-preview-table"><div><span>原来的名字</span><span>新的名字</span></div>{[832, 833, 834].map((number, index) => <div key={number}><span><FileImage size={13} />IMG_0{number}.png</span><span><ArrowRight size={12} />{state.runState === 'complete' ? `灵感收集_0${index + 1}.png` : <i className="rename-output-placeholder">等待预览</i>}</span></div>)}</div><div className="app-run-row"><span>先看预览，再放心整理</span><button className="app-primary" disabled={!loaded} onClick={state.runPreview}><Play size={13} />预览命名结果</button></div><AppFooter /></div>;
}
function FocusPreview() {
  const [mode, setMode] = useState('专注');
  const [started, setStarted] = useState(false);
  return <div className="demo-app focus-app"><div className="focus-app-heading"><span className="focus-leaf">✳</span><DemoTag /><h2>此刻，只做一件事。</h2><p>把注意力留给眼前，让时间慢慢发生。</p></div><div className="focus-mode">{['专注', '休息'].map(value => <button className={mode === value ? 'selected' : ''} onClick={() => { setMode(value); setStarted(false); }} key={value}>{value}</button>)}</div><div className="large-focus-timer"><svg viewBox="0 0 240 240"><circle cx="120" cy="120" r="110" /><circle className="focus-progress" cx="120" cy="120" r="110" /></svg><div><strong>{mode === '专注' ? '25' : '05'}<span>:</span>00</strong><small>{started ? '留在这个当下' : '准备好，留一点时间给自己'}</small></div></div><div className="focus-controls"><button className="focus-main-button" onClick={() => setStarted(value => !value)}>{started ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}{started ? '暂停一下' : '开始专注'}</button><button className="focus-reset" aria-label="重置专注界面" onClick={() => setStarted(false)}><RotateCcw size={17} /></button></div><div className="focus-today"><span>今天已经留给自己的时间</span><strong>50 <small>分钟</small><b />2 <small>次专注</small></strong></div><AppFooter /></div>;
}
function NewPreview() {
  return <div className="demo-app new-app"><div className="new-app-symbol"><Sparkles size={29} strokeWidth={1.4} /><span /></div><span className="new-app-label">你的新工具 · 布局草稿</span><h2>先从一个小功能开始。</h2><p>把常做的事情放在一起，<br />让下一次使用变得简单一点。</p><div className="new-wireframe"><div className="wireframe-top"><i /><i /><i /></div><div className="wireframe-body"><div><span /><span /><span /></div><div className="wireframe-input"><Upload size={22} strokeWidth={1.3} /><span>输入区域</span></div><div className="wireframe-action"><span /><button>开始<ArrowRight size={11} /></button></div></div></div><div className="new-app-note"><span />在左侧补充想法，一起确定工具的样子。</div></div>;
}
