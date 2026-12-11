/**
 * 复制到剪贴板：先走异步剪贴板，失败再退到 execCommand，只有真的写进去才返回 true。
 * 报告页的“复制建议”和“复制函件”以前各写一套，行为已经不一致过，统一到这里。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 权限被拒或被浏览器拦下，继续走兼容路径。
    }
  }
  let area: HTMLTextAreaElement | null = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area?.remove();
  }
}
