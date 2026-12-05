import { useEffect, type RefObject } from "react";
import { closeTopLayer, supportsTopLayerExit } from "./webPlatform.js";

/**
 * 原生模态 <dialog> 生命周期同步：
 * - 通过 showModal() 进顶层（原生 inert、焦点锁定、Esc / 移动端返回手势关闭、关闭后归还焦点）；
 * - 配合 closedby="any" 实现轻触遮罩关闭，并为不支持 closedby 的浏览器（如 Safari）提供坐标回退；
 * - 配合 data-closing 为不支持 overlay / display 离散过渡的浏览器提供平滑退场动画。
 */
export function useModalDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void,
  { lightDismiss = true }: { lightDismiss?: boolean } = {},
) {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      dialog.removeAttribute("data-closing");
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      void closeTopLayer(dialog);
    }
  }, [dialogRef, open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      // 清空 returnValue，避免 Esc 关闭时残留上次按钮值
      dialog.returnValue = "";
      dialog.removeAttribute("data-closing");
      onClose();
    };

    const handleCancel = (event: Event) => {
      // 支持原生顶层退场过渡时交由浏览器直接处理；否则拦截 cancel 走退场动画
      if (!supportsTopLayerExit() && event.cancelable) {
        event.preventDefault();
        void closeTopLayer(dialog);
      }
    };

    dialog.addEventListener("close", handleClose);
    dialog.addEventListener("cancel", handleCancel);

    // closedby="any" 降级（Safari 等暂不支持 HTMLDialogElement.prototype.closedBy 的浏览器）
    // 检测指针坐标而非 event.target，且要求按下与抬起均在对话框外，防止拖选文本误关
    let cleanupLightDismiss: (() => void) | undefined;
    if (lightDismiss && !("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          pressedOutside = false;
          void closeTopLayer(dialog);
        } else {
          pressedOutside = false;
        }
      };
      dialog.addEventListener("pointerdown", onPointerDown);
      dialog.addEventListener("pointerup", onPointerUp);
      cleanupLightDismiss = () => {
        dialog.removeEventListener("pointerdown", onPointerDown);
        dialog.removeEventListener("pointerup", onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      dialog.removeEventListener("cancel", handleCancel);
      cleanupLightDismiss?.();
    };
  }, [dialogRef, onClose, lightDismiss]);
}
