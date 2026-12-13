// 评审原型使用 packages/ui/src/ai/ai-markdown.tsx 的分块解析快照。
const HR_REGEX = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const TABLE_SEP_REGEX = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;
function splitTableRow(line) {
    const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return trimmed.split('|').map((cell) => cell.trim());
}
function isBlockStart(lines, idx) {
    const line = lines[idx];
    const trimmed = line.trim();
    if (!trimmed)
        return true;
    if (trimmed.startsWith('```'))
        return true;
    if (HR_REGEX.test(line))
        return true;
    if (/^#{1,6}\s+/.test(trimmed))
        return true;
    if (/^\s*>\s?/.test(line))
        return true;
    if (/^\s*[-*+]\s+/.test(line))
        return true;
    if (/^\s*\d+\.\s+/.test(line))
        return true;
    if (trimmed.includes('|') && idx + 1 < lines.length && TABLE_SEP_REGEX.test(lines[idx + 1]))
        return true;
    return false;
}
/** 轻量安全 GFM Markdown 解析器：支持表格、引用块、分割线、围栏代码、标题、有序/无序列表与流式增量 */
function parseMarkdownBlocks(text) {
    const blocks = [];
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) {
            i += 1;
            continue;
        }
        // 1. 围栏代码块（兼容流式尚未闭合的 ```）
        if (trimmed.startsWith('```')) {
            const lang = trimmed.slice(3).trim();
            const codeLines = [];
            i += 1;
            while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
                codeLines.push(lines[i]);
                i += 1;
            }
            if (i < lines.length)
                i += 1;
            blocks.push({ type: 'code', lang: lang || 'text', content: codeLines.join('\n') });
            continue;
        }
        // 2. 水平分割线（--- / *** / ___）
        if (HR_REGEX.test(line)) {
            blocks.push({ type: 'hr' });
            i += 1;
            continue;
        }
        // 3. 标题（# ~ ######）
        const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
        if (headingMatch) {
            blocks.push({ type: 'heading', level: headingMatch[1].length, content: headingMatch[2].trim() });
            i += 1;
            continue;
        }
        // 4. GFM 表格（表头行 + 分隔行 |---|---| + 数据行）
        if (trimmed.includes('|') && i + 1 < lines.length && TABLE_SEP_REGEX.test(lines[i + 1])) {
            const headers = splitTableRow(line);
            i += 2;
            const rows = [];
            while (i < lines.length && lines[i].trim().includes('|') && !HR_REGEX.test(lines[i])) {
                rows.push(splitTableRow(lines[i]));
                i += 1;
            }
            blocks.push({ type: 'table', headers, rows });
            continue;
        }
        // 5. 引用块（> ...）
        if (/^\s*>\s?/.test(line)) {
            const quoteLines = [];
            while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
                i += 1;
            }
            blocks.push({ type: 'blockquote', lines: quoteLines });
            continue;
        }
        // 6. 无序列表
        if (/^\s*[-*+]\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
                items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
                i += 1;
            }
            blocks.push({ type: 'ul', items });
            continue;
        }
        // 7. 有序列表
        if (/^\s*\d+\.\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
                i += 1;
            }
            blocks.push({ type: 'ol', items });
            continue;
        }
        // 8. 普通段落
        const paraLines = [line];
        i += 1;
        while (i < lines.length && !isBlockStart(lines, i)) {
            paraLines.push(lines[i]);
            i += 1;
        }
        blocks.push({ type: 'paragraph', content: paraLines.join('\n') });
    }
    return blocks;
}
/** 行内渲染：支持 **加粗**、*斜体*、~~删除线~~、`行内代码` 与安全 https? 链接 */
