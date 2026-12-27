import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';

const RAW_CAMERA_MEDIA_CANVAS_EN = {
  'ppe.rawCanvas.faceStatus': 'Face match · Not manually verified',
  'ppe.rawCanvas.faceDescription': 'Face match for {{name}}, not manually verified.',
  'ppe.rawCanvas.ariaLabel': 'Raw unanalyzed camera live video stream',
  'ppe.rawCanvas.alignedAriaLabel': 'Live camera video stream with aligned AI overlays',
  'ppe.rawCanvas.configuredRegions': 'Configured observation regions: {{count}}',
} as const;

export type RawCameraMediaCanvasCopyKey = keyof typeof RAW_CAMERA_MEDIA_CANVAS_EN;

const RAW_CAMERA_MEDIA_CANVAS_VI: Record<RawCameraMediaCanvasCopyKey, string> = {
  'ppe.rawCanvas.faceStatus': 'Khớp Face · Chưa xác minh thủ công',
  'ppe.rawCanvas.faceDescription': 'Face khớp với {{name}}, chưa xác minh thủ công.',
  'ppe.rawCanvas.ariaLabel': 'Luồng video trực tiếp gốc từ camera chưa qua phân tích',
  'ppe.rawCanvas.alignedAriaLabel': 'Luồng video trực tiếp từ camera kèm lớp phủ AI đã khớp khung',
  'ppe.rawCanvas.configuredRegions': 'Vùng quan sát đã cấu hình: {{count}}',
};

let isCatalogRegistered = false;

export function registerRawCameraMediaCanvasCatalog(): void {
  if (isCatalogRegistered) {
    return;
  }
  registerFeatureCatalog({
    en: RAW_CAMERA_MEDIA_CANVAS_EN,
    vi: RAW_CAMERA_MEDIA_CANVAS_VI,
  });
  isCatalogRegistered = true;
}

registerRawCameraMediaCanvasCatalog();
