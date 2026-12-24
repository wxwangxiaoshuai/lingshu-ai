import { useState } from 'react';
import {
  AppIcon, Avatar, Button, ButtonGroup, Checkbox, Combobox, DatePicker, DateRange, DocumentPreview, FileUploader, FormField, LocalFilePicker, Progress, ProgressRing, RadioGroup, TimePicker,
  SegmentedControl, SegmentedMeter, Skeleton, Switch, Tag, TextInput, TextMark, Textarea, type DateRangeValue, type UploadedFile,
} from '@lingshu/ui';
import { Section, Specimen } from '../Section';

const VARIANTS = ['primary', 'secondary', 'brand-outline', 'text', 'success-outline', 'danger-ghost', 'danger-outline', 'danger', 'ai'] as const;
const TONES = ['blue', 'wathet', 'turquoise', 'green', 'yellow', 'orange', 'red', 'gray'] as const;
const OPTIONS = [{ value: 'a', label: '北京朝阳店' }, { value: 'b', label: '上海徐汇店' }, { value: 'c', label: '杭州西湖店' }];
const REMOTE_TENANT_OPTIONS = [
  { value: 'tn_01', label: '星辰烘焙连锁', description: 'tn_01 · 华东 12 店' },
  { value: 'tn_02', label: '青禾茶饮品牌', description: 'tn_02 · 华南 8 店' },
  { value: 'tn_03', label: '云帆汽服中心', description: 'tn_03 · 华北 5 店' },
];

/** L1 基础控件状态矩阵：默认 / 悬停(真实交互) / 禁用 / 加载 / 错误 */
const LICENSE: readonly UploadedFile[] = [{ fileId: 'file_demo', name: '营业执照.pdf', sizeBytes: 248_000 }];

export function ControlSection() {
  const [preview, setPreview] = useState<number | null>(null);
  const [seg, setSeg] = useState<'day' | 'week'>('week');
  const [store, setStore] = useState('a');
  const [tenantPick, setTenantPick] = useState('tn_01');
  const [tenantQuery, setTenantQuery] = useState('');
  const filteredTenants = REMOTE_TENANT_OPTIONS.filter(
    (o) => !tenantQuery.trim() || o.label.includes(tenantQuery.trim()) || o.description.includes(tenantQuery.trim()),
  );
  const [files, setFiles] = useState<readonly UploadedFile[]>([]);
  const [singleDate, setSingleDate] = useState<string | null>('2026-12-04');
  const [clock, setClock] = useState<string | null>('10:30');
  const [rangeDate, setRangeDate] = useState<DateRangeValue>({ from: '2026-12-01', to: '2026-12-04' });
  return (
    <Section id="controls" title="L1 控件状态矩阵" hint="悬停、聚焦、按下请直接用鼠标与键盘体验；禁用 / 加载 / 错误态静态展示。">
      <Specimen label="Button 变体 × 默认 / 禁用 / 加载">
        {VARIANTS.map((v) => (
          <div key={v} className="flex items-center gap-2">
            <Button variant={v}>{v}</Button>
            <Button variant={v} disabled>禁用</Button>
            <Button variant={v} loading>加载</Button>
          </div>
        ))}
      </Specimen>
      <Specimen label="Button 尺寸 / ButtonGroup">
        <Button size="sm">sm</Button>
        <Button size="md">md</Button>
        <Button size="lg">lg</Button>
        <ButtonGroup><Button>日</Button><Button>周</Button><Button>月</Button></ButtonGroup>
      </Specimen>
      <Specimen label="输入类：默认 / 禁用 / 错误" className="grid gap-4 sm:grid-cols-3">
        <FormField label="手机号">{(c) => <TextInput {...c} placeholder="请输入" />}</FormField>
        <FormField label="禁用">{(c) => <TextInput {...c} disabled defaultValue="不可编辑" />}</FormField>
        <FormField label="错误" error="请输入 11 位手机号">{(c) => <TextInput {...c} defaultValue="138" />}</FormField>
        <FormField label="备注">{(c) => <Textarea {...c} rows={2} />}</FormField>
        <FormField label="门店（Combobox）">
          {(c) => <Combobox id={c.id} aria-label="门店" options={OPTIONS} value={store} onValueChange={setStore} />}
        </FormField>
        <FormField label="远程检索与双行（Combobox）">
          {(c) => (
            <Combobox
              id={c.id}
              aria-label="灰度测试商家"
              options={filteredTenants}
              value={tenantPick}
              onValueChange={setTenantPick}
              shouldFilter={false}
              onSearchChange={setTenantQuery}
              searchPlaceholder="按商家名或租户 ID 检索…"
            />
          )}
        </FormField>
        <FormField label="单日选择（DatePicker）">
          {() => <DatePicker value={singleDate} onChange={setSingleDate} />}
        </FormField>
        <FormField label="日期区间（DateRange）">
          {() => <DateRange value={rangeDate} onChange={setRangeDate} />}
        </FormField>
        <FormField label="日期禁用态">
          {() => <DatePicker value="2026-12-04" onChange={() => undefined} disabled />}
        </FormField>
        <FormField label="时间（TimePicker）">
          {() => <TimePicker value={clock} onChange={setClock} minMinute={8 * 60} maxMinute={21 * 60} ariaLabel="触达时间" />}
        </FormField>
      </Specimen>
      <Specimen label="Checkbox / RadioGroup / Switch / SegmentedControl">
        <Checkbox label="已选" defaultChecked />
        <Checkbox label="半选" checked="indeterminate" />
        <Checkbox label="禁用" disabled />
        <RadioGroup aria-label="示例单选" orientation="horizontal" defaultValue="a" options={OPTIONS} />
        <Switch aria-label="示例开关" defaultChecked label="开启" />
        <Switch aria-label="禁用开关" disabled label="禁用" />
        <SegmentedControl aria-label="周期" value={seg} onValueChange={setSeg} options={[{ value: 'day', label: '日' }, { value: 'week', label: '周' }]} />
      </Specimen>
      <Specimen label="Tag 八色 / Avatar / AppIcon / Progress / Skeleton">
        {TONES.map((t) => <Tag key={t} tone={t} dot>{t}</Tag>)}
        <Avatar name="王星" size="sm" />
        <Avatar name="李明" size="md" />
        <Avatar name="张三" size="lg" />
        <AppIcon hue="blue">灵</AppIcon>
        <AppIcon hue="orange" size="lg">枢</AppIcon>
        <Progress aria-label="进度 60%" value={60} className="w-40" />
        <Progress aria-label="不确定进度" className="w-40" />
        <ProgressRing aria-label="提及率 67%" value={67} />
        <ProgressRing aria-label="尚无提及率" />
        <SegmentedMeter
          aria-label="分段容量示例"
          budget={1500}
          totalLabel="620 / 1,500 Tokens"
          segments={[
            { key: 'profile', label: '经营画像', value: 360, tone: 'brand' },
            { key: 'team', label: '团队规范', value: 180, tone: 'accent' },
            { key: 'personal', label: '个人偏好', value: 80, tone: 'muted' },
          ]}
        />
        <Skeleton className="h-4 w-32" />
      </Specimen>
      <Specimen label="DocumentPreview · 附件切换与缩放">
        <Button onClick={() => setPreview(0)}>预览示例图片</Button>
        {preview !== null && <DocumentPreview files={[
          { fileId: 'mark', name: '品牌图标.png', previewUrl: '/icon-512.png' },
          { fileId: 'touch', name: '触屏图标.png', previewUrl: '/apple-touch-icon.png' },
        ]} index={preview} onIndexChange={setPreview} onClose={() => setPreview(null)} />}
      </Specimen>
      <Specimen label="FileUploader 空 / 上传中 / 已选 / 失败 / 达到上限">
        <FileUploader
          label="空"
          accept={['image/png', 'image/jpeg', 'application/pdf']}
          maxSizeBytes={10 * 1024 * 1024}
          value={files}
          onUpload={async (file) => {
            const next = { fileId: `file_${file.name}`, name: file.name, sizeBytes: file.size };
            setFiles((curr) => [...curr, next]);
            return next;
          }}
          onPreview={async () => 'about:blank'}
          onRemove={(fileId) => setFiles((curr) => curr.filter((item) => item.fileId !== fileId))}
        />
        <FileUploader label="上传中" accept={['image/png']} maxSizeBytes={1024} value={[]} fixture={{ name: '执照.png', progress: 0.45 }} onUpload={async () => LICENSE[0]!} onPreview={async () => 'about:blank'} onRemove={() => undefined} />
        <FileUploader label="已选" accept={['application/pdf']} maxSizeBytes={1024} value={LICENSE} onUpload={async () => LICENSE[0]!} onPreview={async () => 'about:blank'} onRemove={() => undefined} />
        <FileUploader label="失败" accept={['image/png']} maxSizeBytes={1024} value={[]} fixture={{ name: '执照.png', progress: 0, error: '上传失败，请重试' }} onUpload={async () => LICENSE[0]!} onPreview={async () => 'about:blank'} onRemove={() => undefined} />
        <FileUploader label="达到上限" accept={['image/png']} maxSizeBytes={1024} maxCount={1} value={LICENSE} onUpload={async () => LICENSE[0]!} onPreview={async () => 'about:blank'} onRemove={() => undefined} />
      </Specimen>
      <Specimen label="LocalFilePicker 与 TextMark（高亮词块）" className="grid gap-4 sm:grid-cols-2">
        <LocalFilePicker
          accept={['.csv', 'text/csv']}
          label="选择本地 CSV 词库文件"
          hint="支持 UTF-8 编码，单次最多 1000 条"
          selectedFileName="platform-words.csv"
          onSelect={() => undefined}
          onClear={() => undefined}
        />
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <TextMark tone="danger" active onClick={() => undefined}>强制拦截词</TextMark>
            <TextMark tone="warning" onClick={() => undefined}>风险预警词</TextMark>
            <TextMark tone="brand">建议替换词</TextMark>
          </div>
        </div>
      </Specimen>
    </Section>
  );
}
