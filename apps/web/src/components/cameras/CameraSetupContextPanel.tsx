import { IconAlertTriangle, IconEye } from '../icons';
import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { CameraResponse } from '@smartsite/contracts/management';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { CAMERA_BUTTON_STYLES } from './camera-dialog-styles';
import {
  CameraApplicationStatusSummary,
  CameraApplicationStatusContent,
  type CameraApplicationStatusResult,
  type CameraApplicationStatusContext,
} from './CameraApplicationStatusSummary';
import { useCameraApplicationStatus } from './useCameraApplicationStatus';
import {
  buildGateConfigurationHref,
  registerCameraGateBoundaryCopy,
} from './camera-gate-boundary-copy';
import './camera-setup-workspace-copy';
import type { CameraSetupOpenHandler } from './CameraSetupWorkflow';

registerCameraGateBoundaryCopy();

export type CameraWorkspaceTask = 'source' | 'regions' | 'ppe';

export interface CameraStepScrollRequest {
  cameraId: string;
  task: CameraWorkspaceTask;
  seq: number;
}

const FIXED_HEADER_CLEARANCE_PX = 80;
const MIN_STEP_VISIBLE_WINDOW_PX = 540;
const MIN_STEP_VISIBLE_VIEWPORT_RATIO = 0.6;
const COMFORTABLE_TOP_BAND_PX = 260;
const STEP_SCROLL_SETTLE_MS = 1200;

function scrollStepIntoViewIfObscured(stepEl: HTMLElement): boolean {
  const rect = stepEl.getBoundingClientRect();
  if (rect.height <= 0) return false;
  const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
  const clippedAboveHeader = rect.top < FIXED_HEADER_CLEARANCE_PX;
  const requiredVisibleRoom =
    viewportHeight > 0
      ? Math.min(
          MIN_STEP_VISIBLE_WINDOW_PX,
          Math.round(viewportHeight * MIN_STEP_VISIBLE_VIEWPORT_RATIO),
        )
      : 0;
  const remainingRoom = viewportHeight - rect.top;
  const littleRoomRemains =
    viewportHeight > 0 &&
    rect.top > FIXED_HEADER_CLEARANCE_PX &&
    (remainingRoom < requiredVisibleRoom ||
      (rect.top > COMFORTABLE_TOP_BAND_PX && rect.bottom > viewportHeight));
  if (!clippedAboveHeader && !littleRoomRemains) return false;
  stepEl.scrollIntoView?.({ behavior: 'auto', block: 'start' });
  return true;
}

const en = {
  'cameraSetup.taskUnsaved': 'Unsaved',
  'cameraSetup.taskSaving': 'Saving…',
  'cameraSetup.stagesDisclosureLabel': 'Independent setup overview',
  'cameraSetup.stage1Title': 'Register & connect camera',
  'cameraSetup.stage1Body':
    'Save the camera name, code and connection ID. Open Connect camera to start the stream. Keep RTSP URLs and passwords out of the registration form.',
  'cameraSetup.stage2Title': 'Open live monitoring anytime',
  'cameraSetup.stage2Body':
    'Open PPE or Zone monitoring as soon as video starts. You can draw areas and set PPE rules later.',
  'cameraSetup.stage3Title': 'Monitoring areas & reference image (optional)',
  'cameraSetup.stage3Body':
    'In Monitoring areas, select View image or Draw new region. Confirm the view and draw the boundary within five minutes.',
  'cameraSetup.stage4Title': 'PPE policy & applied status (optional)',
  'cameraSetup.stage4Body':
    'Set a camera default or choose rules for each area. Check the applied status to see whether the AI has received your changes.',
  'cameraSetup.catalogBreakdown': '{{active}} enabled · {{inactive}} disabled',
  'cameraSetup.scopeReadOnlyReason':
    'Read-only catalog scope: only the assigned Site Manager can register cameras, change status, or edit Zone and region policies.',
  'cameraSetup.scopeManagerReason':
    'Site Manager scope: edit Zones, cameras, and regions directly, and view monitoring feeds for your assigned Site. Safety case review and alert inbox actions remain Safety Officer responsibilities.',
  'cameraSetup.revisionLabel': 'Saved config version',
  'cameraSetup.savedConfigVersionStatus':
    'Saved config version v{{version}}; worker application status unavailable.',
  'cameraSetup.savedMetadataOnlyActiveHint':
    'Saved status is Enabled in configuration only (not worker-applied or ready). Open Regions to review reference-frame status or Manage for source details.',
  'cameraSetup.savedMetadataOnlyInactiveHint':
    'Saved status is Disabled in configuration only. Open Manage to review source details or enable the camera before checking region reference status.',
  'cameraSetup.savedMetadataOnlyReadOnlyActiveHint':
    'Saved status is Enabled in configuration only (not worker-applied or ready). Check the camera status summary when available for worker receipts and reference-frame validity.',
  'cameraSetup.savedMetadataOnlyReadOnlyInactiveHint':
    'Saved status is Disabled in configuration only. Check the camera status summary when available for worker receipts; camera activation is a Site Manager action.',
  'cameraSetup.revisionDistinctionDisclosure':
    'Catalog status (Enabled/Disabled) and vN reflect saved configuration only, not worker application or live video. Check the selected camera status summary for worker receipts and Regions for reference-frame status.',
  'cameraSetup.revisionDistinctionReadOnlyDisclosure':
    'Catalog status (Enabled/Disabled) and vN reflect saved configuration only, not worker application or live video. Check the selected camera status summary for worker receipts and reference-frame validity.',
  'cameraSetup.sourceIdDisclosure':
    'Camera connection ID is a fixed identifier saved for this camera (viewed in Manage; not an editable RTSP URL or credential). Saving it does not verify live video or mark the camera connected.',
  'cameraSetup.sourceIdReadOnlyDisclosure':
    'Camera connection ID is managed by the assigned Site Manager (not an editable URL or credential); saving it does not verify source status or connection.',
  'cameraSetup.metadataDisclosureLabel': 'Configuration & revision details',
  'cameraSetup.selectedHeading': 'Selected camera',
  'cameraSetup.selectedActiveNext':
    'Open PPE or Zone monitoring independently whenever a video source is active. Monitoring areas and Camera PPE policy are optional, independent setup steps — Enabled in configuration does not mean connected or applied; check configuration status below.',
  'cameraSetup.selectedInactiveNext':
    'Disabled in configuration — this camera will not run monitoring until enabled. Open Manage to enable it, then verify its source and reference image in Regions.',
  'cameraSetup.editSelectedRegions': 'Edit observation regions ({{code}})',
  'cameraSetup.configureSelectedPpe': 'Configure PPE policy ({{code}})',
  'cameraSetup.editSelectedManage': 'Edit camera settings ({{code}})',
  'cameraSetup.enableSelectedManage': 'Open Manage to enable ({{code}})',
  'cameraSetup.openSelectedMonitorPpe': 'Open PPE monitoring ({{code}})',
  'cameraSetup.openSelectedMonitorZones': 'Open Zone monitoring ({{code}})',
  'cameraSetup.selectCameraBtn': 'Select {{code}}',
  'cameraSetup.selectedCameraBtn': 'Selected {{code}}',
  'cameraSetup.technicalSourceDetails': 'Technical source details',
  'cameraSetup.disabledStageHeading': 'Camera is disabled',
  'cameraSetup.disabledStageBody':
    'Test a video source below, or enable {{code}} (v{{version}}) to draw areas and run AI.',
  'cameraSetup.disabledStageReadOnlyBody':
    '{{name}} ({{code}}, v{{version}}) is disabled. Only the Site Manager can enable it.',
  'cameraSetup.disabledStageAction': 'Enable camera in settings ({{code}})',
  'cameraSetup.navTabAttention': 'Needs attention',
  'cameraSetup.navBlockedDisabledManager':
    'Monitoring areas and PPE policy are blocked while this camera is disabled in configuration.',
  'cameraSetup.navBlockedDisabledReadOnly':
    'This camera is disabled in configuration. Only the assigned Site Manager can enable it.',
  'cameraSetup.navBlockedReference':
    'Blocked: confirm a fresh reference image in Monitoring areas before applying AI rules (keep this saved camera record).',
  'cameraSetup.navBlockedSource':
    'Source temporarily unavailable: check or reconnect the video source in Connect camera and refresh — keep this saved camera record. Live video is separate from applied AI rules.',
  'cameraSetup.navBlockedNotIssued':
    'Optional setup: connect the camera or configure Monitoring areas and PPE policy independently in any order.',
  'cameraSetup.liveMonitoringTitle': 'Live monitoring',
  'cameraSetup.liveMonitoringHint':
    'Live video depends on an active video source. Areas and PPE rules are optional and can be set independently.',
  'cameraSetup.navGoSource': 'Go to Connect camera',
  'cameraSetup.navGoRegions': 'Go to Monitoring areas',
  'cameraSetup.navGoPpe': 'Go to PPE policy',
  'cameraSetup.navResumeRegionDraft':
    'Unsaved area changes on {{code}}. Return to save or discard.',
  'cameraSetup.navResumePpeDraft': 'Unsaved PPE changes on {{code}}. Return to save or reset.',
  'cameraSetup.navResumeBothDrafts': 'Unsaved area and PPE changes on {{code}}. Return to save.',
  'cameraSetup.navResumeRegionsBtn': 'Resume areas',
  'cameraSetup.navResumePpeBtn': 'Resume PPE',
  'cameraSetup.mobileHealthyApplied': 'Applied',
  'cameraSetup.mobileDetailsToggle': 'Details & settings',
  'cameraSetup.savedVersionShort': 'Saved v{{version}}',
  'cameraSetup.stepStatusConnected': 'Connected',
  'cameraSetup.stepStatusSaved': 'Saved',
  'cameraSetup.stepStatusSavedCount': 'Saved ({{count}})',
  'cameraSetup.stepStatusNoAreas': 'No areas yet',
  'cameraSetup.stepStatusNotSet': 'Not set',
  'cameraSetup.stepStatusNotConnected': 'Not connected',
  'cameraSetup.stepEditAction': 'Edit',
  'cameraSetup.stepOpenAction': 'Open',
  'cameraSetup.stepNextRegions': 'Next: {{step}}. Monitoring areas',
  'cameraSetup.stepNextPpe': 'Next: {{step}}. PPE policy',
  'cameraSetup.compactManageAction': 'Settings',
  'cameraSetup.compactEnableAction': 'Enable camera',
  'cameraSetup.compactDiagnosticsToggle': 'Diagnostics',
};

const vi: Record<keyof typeof en, string> = {
  'cameraSetup.taskUnsaved': 'Chưa lưu',
  'cameraSetup.taskSaving': 'Đang lưu…',
  'cameraSetup.stagesDisclosureLabel': 'Tổng quan thiết lập độc lập',
  'cameraSetup.stage1Title': 'Đăng ký & kết nối camera',
  'cameraSetup.stage1Body':
    'Lưu tên, mã camera và mã kết nối. Mở Kết nối camera để bật video. Không nhập địa chỉ RTSP hoặc mật khẩu vào mẫu đăng ký.',
  'cameraSetup.stage2Title': 'Mở giám sát trực tiếp bất cứ lúc nào',
  'cameraSetup.stage2Body':
    'Khi có hình, mở Giám sát bảo hộ hoặc Khu vực hạn chế để xem ngay. Bạn có thể vẽ vùng và đặt quy định PPE sau.',
  'cameraSetup.stage3Title': 'Vùng giám sát & ảnh tham chiếu (tùy chọn)',
  'cameraSetup.stage3Body':
    'Trong Vùng giám sát, chọn Xem ảnh hoặc Vẽ vùng mới. Kiểm tra góc nhìn rồi vẽ vùng trong vòng 5 phút.',
  'cameraSetup.stage4Title': 'Chính sách PPE & trạng thái áp dụng (tùy chọn)',
  'cameraSetup.stage4Body':
    'Đặt quy định chung cho camera hoặc chọn riêng cho từng vùng. Sau khi lưu, xem trạng thái áp dụng để biết máy AI đã nhận thay đổi chưa.',
  'cameraSetup.catalogBreakdown': '{{active}} đang bật · {{inactive}} đang tắt',
  'cameraSetup.scopeReadOnlyReason':
    'Phạm vi xem danh mục: chỉ Quản lý công trường được phân công mới được đăng ký camera, đổi trạng thái hoặc sửa khu vực và vùng quan sát.',
  'cameraSetup.scopeManagerReason':
    'Phạm vi Quản lý công trường: sửa trực tiếp khu vực, camera và vùng quan sát, đồng thời xem luồng giám sát của công trường được phân công. Xử lý hồ sơ an toàn và hộp thư cảnh báo thuộc quyền Cán bộ an toàn.',
  'cameraSetup.revisionLabel': 'Phiên bản cấu hình đã lưu',
  'cameraSetup.savedConfigVersionStatus':
    'Phiên bản cấu hình đã lưu v{{version}}; chưa có trạng thái áp dụng từ máy xử lý camera.',
  'cameraSetup.savedMetadataOnlyActiveHint':
    'Trạng thái đã lưu chỉ cho biết Đang bật trong cấu hình (chưa xác nhận camera đã áp dụng hay sẵn sàng). Mở Vùng quan sát để xem trạng thái ảnh tham chiếu hoặc Quản lý để xem chi tiết nguồn.',
  'cameraSetup.savedMetadataOnlyInactiveHint':
    'Trạng thái đã lưu chỉ cho biết Đang tắt trong cấu hình. Mở Quản lý để xem chi tiết nguồn hoặc bật camera trước khi kiểm tra trạng thái ảnh tham chiếu vùng quan sát.',
  'cameraSetup.savedMetadataOnlyReadOnlyActiveHint':
    'Trạng thái đã lưu chỉ cho biết Đang bật trong cấu hình (chưa xác nhận camera đã áp dụng hay sẵn sàng). Xem tóm tắt trạng thái camera khi khả dụng để kiểm tra xác nhận áp dụng và độ hợp lệ của khung tham chiếu.',
  'cameraSetup.savedMetadataOnlyReadOnlyInactiveHint':
    'Trạng thái đã lưu chỉ cho biết Đang tắt trong cấu hình. Xem tóm tắt trạng thái camera khi khả dụng để kiểm tra xác nhận áp dụng; việc bật camera thuộc quyền Quản lý công trường.',
  'cameraSetup.revisionDistinctionDisclosure':
    'Trạng thái danh mục (Đang bật/Đang tắt) và vN chỉ phản ánh cấu hình đã lưu, không đồng nghĩa camera đã áp dụng hay có video trực tiếp. Xem tóm tắt trạng thái ở camera đang chọn để kiểm tra xác nhận áp dụng và mở Vùng quan sát để xem trạng thái ảnh tham chiếu.',
  'cameraSetup.revisionDistinctionReadOnlyDisclosure':
    'Trạng thái danh mục (Đang bật/Đang tắt) và vN chỉ phản ánh cấu hình đã lưu, không đồng nghĩa camera đã áp dụng hay có video trực tiếp. Xem tóm tắt trạng thái ở camera đang chọn để kiểm tra xác nhận áp dụng và độ hợp lệ của khung tham chiếu.',
  'cameraSetup.sourceIdDisclosure':
    'Mã kết nối camera là mã định danh cố định đã lưu cho camera này (xem trong Quản lý; không phải URL RTSP hay thông tin đăng nhập). Lưu mã này không xác nhận nguồn hình đang chạy hay đã kết nối.',
  'cameraSetup.sourceIdReadOnlyDisclosure':
    'Mã kết nối camera do Quản lý công trường được phân công quản lý (không phải URL hay thông tin xác thực); thao tác lưu không xác nhận trạng thái nguồn hay kết nối.',
  'cameraSetup.metadataDisclosureLabel': 'Chi tiết cấu hình & phiên bản',
  'cameraSetup.selectedHeading': 'Camera đang chọn',
  'cameraSetup.selectedActiveNext':
    'Bạn có thể mở giám sát PPE hoặc khu vực độc lập bất cứ lúc nào khi nguồn hình đang hoạt động. Vùng quan sát và Chính sách PPE là các bước thiết lập tùy chọn, độc lập — Đang bật trong cấu hình không đồng nghĩa đã kết nối hay đã áp dụng; hãy xem trạng thái áp dụng bên dưới.',
  'cameraSetup.selectedInactiveNext':
    'Đang tắt trong cấu hình — camera này sẽ chưa chạy giám sát cho đến khi bật lại. Mở Quản lý để bật, rồi kiểm tra kết nối nguồn và ảnh cấu hình tại Vùng quan sát.',
  'cameraSetup.editSelectedRegions': 'Sửa vùng quan sát ({{code}})',
  'cameraSetup.configureSelectedPpe': 'Cấu hình chính sách PPE ({{code}})',
  'cameraSetup.editSelectedManage': 'Sửa cài đặt camera ({{code}})',
  'cameraSetup.enableSelectedManage': 'Mở Quản lý để bật ({{code}})',
  'cameraSetup.openSelectedMonitorPpe': 'Mở giám sát PPE ({{code}})',
  'cameraSetup.openSelectedMonitorZones': 'Mở giám sát khu vực ({{code}})',
  'cameraSetup.selectCameraBtn': 'Chọn {{code}}',
  'cameraSetup.selectedCameraBtn': 'Đang chọn {{code}}',
  'cameraSetup.technicalSourceDetails': 'Chi tiết nguồn kỹ thuật',
  'cameraSetup.disabledStageHeading': 'Camera đang tắt',
  'cameraSetup.disabledStageBody':
    'Có thể kiểm tra nguồn hình bên dưới, hoặc bật {{code}} (v{{version}}) để vẽ vùng và chạy AI.',
  'cameraSetup.disabledStageReadOnlyBody':
    '{{name}} ({{code}}, v{{version}}) đang tắt. Chỉ Quản lý công trường mới có thể bật.',
  'cameraSetup.disabledStageAction': 'Bật camera trong cài đặt ({{code}})',
  'cameraSetup.navTabAttention': 'Cần xử lý',
  'cameraSetup.navBlockedDisabledManager':
    'Cấu hình vùng giám sát và chính sách PPE đang bị chặn vì camera này đang tắt trong cấu hình.',
  'cameraSetup.navBlockedDisabledReadOnly':
    'Camera này đang tắt trong cấu hình. Chỉ Quản lý công trường được phân công mới có thể bật.',
  'cameraSetup.navBlockedReference':
    'Cần xác nhận ảnh cấu hình mới trong Cấu hình vùng giám sát để áp dụng quy tắc AI (giữ nguyên hồ sơ camera này).',
  'cameraSetup.navBlockedSource':
    'Nguồn hình tạm thời không khả dụng. Kiểm tra kết nối camera. Bạn có thể xem video trước khi thiết lập AI.',
  'cameraSetup.navBlockedNotIssued':
    'Thiết lập tùy chọn: bạn có thể kết nối camera, vẽ vùng giám sát hoặc đặt chính sách PPE độc lập theo bất kỳ thứ tự nào.',
  'cameraSetup.liveMonitoringTitle': 'Giám sát trực tiếp',
  'cameraSetup.liveMonitoringHint':
    'Có thể xem ngay khi có hình từ camera. Vùng giám sát và PPE là hai tùy chọn độc lập, có thể thiết lập sau.',
  'cameraSetup.navGoSource': 'Mở Kết nối camera',
  'cameraSetup.navGoRegions': 'Mở Cấu hình vùng giám sát',
  'cameraSetup.navGoPpe': 'Mở Chính sách PPE',
  'cameraSetup.navResumeRegionDraft': 'Có vùng chưa lưu trên {{code}}. Quay lại để lưu hoặc hủy.',
  'cameraSetup.navResumePpeDraft':
    'Có chính sách PPE chưa lưu trên {{code}}. Quay lại để lưu hoặc đặt lại.',
  'cameraSetup.navResumeBothDrafts':
    'Có vùng và chính sách PPE chưa lưu trên {{code}}. Quay lại để lưu.',
  'cameraSetup.navResumeRegionsBtn': 'Mở lại vùng',
  'cameraSetup.navResumePpeBtn': 'Mở lại PPE',
  'cameraSetup.mobileHealthyApplied': 'Đã nhận cấu hình',
  'cameraSetup.mobileDetailsToggle': 'Chi tiết & cài đặt',
  'cameraSetup.savedVersionShort': 'Đã lưu v{{version}}',
  'cameraSetup.stepStatusConnected': 'Đã kết nối',
  'cameraSetup.stepStatusSaved': 'Đã lưu',
  'cameraSetup.stepStatusSavedCount': 'Đã lưu ({{count}})',
  'cameraSetup.stepStatusNoAreas': 'Chưa có vùng',
  'cameraSetup.stepStatusNotSet': 'Chưa đặt',
  'cameraSetup.stepStatusNotConnected': 'Chưa kết nối',
  'cameraSetup.stepEditAction': 'Sửa',
  'cameraSetup.stepOpenAction': 'Mở',
  'cameraSetup.stepNextRegions': 'Tiếp: {{step}}. Vùng giám sát',
  'cameraSetup.stepNextPpe': 'Tiếp: {{step}}. Chính sách PPE',
  'cameraSetup.compactManageAction': 'Cài đặt',
  'cameraSetup.compactEnableAction': 'Bật camera',
  'cameraSetup.compactDiagnosticsToggle': 'Chẩn đoán',
};

registerFeatureCatalog({ en, vi });

const NARROW_VIEWPORT_QUERY = '(max-width: 1023px)';

function subscribeNarrowViewport(callback: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mql = window.matchMedia(NARROW_VIEWPORT_QUERY);
  mql.addEventListener('change', callback);
  return () => mql.removeEventListener('change', callback);
}

function getNarrowViewportSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(NARROW_VIEWPORT_QUERY).matches;
}

function useIsNarrowViewport(): boolean {
  return useSyncExternalStore(subscribeNarrowViewport, getNarrowViewportSnapshot, () => false);
}

type CameraNavGuidance = {
  state: 'blocked' | 'next';
  messageKey: keyof typeof en;
  attentionTask: CameraWorkspaceTask | null;
  targetTask: CameraWorkspaceTask | null;
  targetActionLabelKey?: keyof typeof en;
  draftResumeTask?: 'regions' | 'ppe';
};

function resolveCameraNavGuidance(params: {
  isSelectedActive: boolean;
  canManageCameras: boolean;
  hasSourceTask: boolean;
  hasPpeTask: boolean;
  activeTask: CameraWorkspaceTask | null;
  regionDraft?: { dirty: boolean; saving: boolean };
  ppeDraft?: { dirty: boolean; saving: boolean };
  effectiveState?: string;
  effectiveReasonCode?: string | null;
  viewValidity?: string;
}): CameraNavGuidance | null {
  const {
    isSelectedActive,
    canManageCameras,
    hasSourceTask,
    hasPpeTask,
    activeTask,
    regionDraft,
    ppeDraft,
    effectiveState,
    effectiveReasonCode,
    viewValidity,
  } = params;
  if (!isSelectedActive) {
    return {
      state: 'blocked',
      messageKey: canManageCameras
        ? 'cameraSetup.navBlockedDisabledManager'
        : 'cameraSetup.navBlockedDisabledReadOnly',
      attentionTask: null,
      targetTask: null,
    };
  }
  if (effectiveState && effectiveState !== 'LOADED') {
    if (
      viewValidity === 'NEEDS_REVALIDATION' ||
      viewValidity === 'UNAVAILABLE' ||
      effectiveReasonCode === 'VIEW_UNAVAILABLE' ||
      effectiveReasonCode === 'RECEIPT_CONTEXT_STALE'
    ) {
      return {
        state: 'blocked',
        messageKey: 'cameraSetup.navBlockedReference',
        attentionTask: canManageCameras ? 'regions' : null,
        targetTask: canManageCameras && activeTask !== 'regions' ? 'regions' : null,
      };
    }
    if (
      effectiveReasonCode === 'NO_WORKER_GENERATION' ||
      effectiveReasonCode === 'WORKER_GENERATION_STALE'
    ) {
      return {
        state: 'blocked',
        messageKey: 'cameraSetup.navBlockedSource',
        attentionTask: canManageCameras && hasSourceTask ? 'source' : null,
        targetTask: canManageCameras && hasSourceTask && activeTask !== 'source' ? 'source' : null,
      };
    }
  }
  if (canManageCameras && !regionDraft?.saving && !ppeDraft?.saving) {
    const parkedRegionDirty = Boolean(regionDraft?.dirty && activeTask !== 'regions');
    const parkedPpeDirty = Boolean(ppeDraft?.dirty && hasPpeTask && activeTask !== 'ppe');
    if (parkedRegionDirty || parkedPpeDirty) {
      const resumeTask: 'regions' | 'ppe' = parkedRegionDirty ? 'regions' : 'ppe';
      return {
        state: 'next',
        messageKey:
          parkedRegionDirty && parkedPpeDirty
            ? 'cameraSetup.navResumeBothDrafts'
            : parkedRegionDirty
              ? 'cameraSetup.navResumeRegionDraft'
              : 'cameraSetup.navResumePpeDraft',
        attentionTask: null,
        targetTask: resumeTask,
        targetActionLabelKey:
          resumeTask === 'regions'
            ? 'cameraSetup.navResumeRegionsBtn'
            : 'cameraSetup.navResumePpeBtn',
        draftResumeTask: resumeTask,
      };
    }
  }
  if (
    effectiveState &&
    effectiveState !== 'LOADED' &&
    effectiveReasonCode === 'CONFIGURATION_NOT_ISSUED'
  ) {
    return {
      state: 'next',
      messageKey: 'cameraSetup.navBlockedNotIssued',
      attentionTask: null,
      targetTask: null,
    };
  }
  return null;
}

export interface CameraGuidedStepBodies {
  source?: ReactNode;
  regions?: ReactNode;
  regionsHasInlineFooter?: boolean;
  ppe?: ReactNode;
}

export type CameraGuidedStepEvidenceState =
  'configured' | 'not-configured' | 'attention' | 'unknown';

export interface CameraGuidedStepEvidence {
  source?: CameraGuidedStepEvidenceState;
  regions?: {
    state: CameraGuidedStepEvidenceState;
    activeCount?: number;
  };
  ppe?: {
    state: CameraGuidedStepEvidenceState;
  };
}

interface CompactTaskNavProps {
  taskId: string;
  selectedCamera: CameraResponse;
  isSelectedActive: boolean;
  canManageCameras: boolean;
  hasSourceTask: boolean;
  activeTask: CameraWorkspaceTask | null;
  regionDraft?: { dirty: boolean; saving: boolean };
  ppeDraft?: { dirty: boolean; saving: boolean };
  disabledStageSlot?: ReactNode;
  stepBodies?: CameraGuidedStepBodies;
  stepEvidence?: CameraGuidedStepEvidence;
  stepScrollRequest?: CameraStepScrollRequest | null;
  onSelectTask?: (task: CameraWorkspaceTask, trigger?: HTMLButtonElement) => void;
  onOpenPpePolicy?: () => void;
  open: CameraSetupOpenHandler;
  effectiveState?: string;
  effectiveReasonCode?: string | null;
  viewValidity?: string;
}

function CompactTaskNavBody({
  taskId,
  selectedCamera,
  isSelectedActive,
  canManageCameras,
  hasSourceTask,
  activeTask,
  regionDraft,
  ppeDraft,
  disabledStageSlot,
  stepBodies,
  stepEvidence,
  stepScrollRequest,
  onSelectTask,
  onOpenPpePolicy,
  open,
  effectiveState,
  effectiveReasonCode,
  viewValidity,
}: CompactTaskNavProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const stepItemRefs = useRef<Partial<Record<CameraWorkspaceTask, HTMLDivElement | null>>>({});
  const hasStepBodies = Boolean(stepBodies);
  const [localScrollRequest, setLocalScrollRequest] = useState<CameraStepScrollRequest | null>(
    null,
  );
  const handledScrollKeyRef = useRef<string | null>(null);
  const effectiveScrollRequest =
    stepScrollRequest !== undefined ? stepScrollRequest : localScrollRequest;
  const showTaskSwitcher = Boolean(
    isSelectedActive && (hasSourceTask || canManageCameras || Boolean(onOpenPpePolicy)),
  );
  const guidance = resolveCameraNavGuidance({
    isSelectedActive,
    canManageCameras,
    hasSourceTask,
    hasPpeTask: Boolean(onOpenPpePolicy),
    activeTask,
    regionDraft,
    ppeDraft,
    effectiveState,
    effectiveReasonCode,
    viewValidity,
  });

  // Keep the blocker visible while offering a way back to an unrelated parked draft.
  const parkedTask =
    guidance?.state === 'blocked' && canManageCameras && !regionDraft?.saving && !ppeDraft?.saving
      ? regionDraft?.dirty && activeTask !== 'regions' && guidance.targetTask !== 'regions'
        ? 'regions'
        : ppeDraft?.dirty &&
            onOpenPpePolicy &&
            activeTask !== 'ppe' &&
            guidance.targetTask !== 'ppe'
          ? 'ppe'
          : null
      : null;

  const triggerTask = (task: CameraWorkspaceTask, trigger: HTMLButtonElement) => {
    if (stepScrollRequest === undefined) {
      setLocalScrollRequest((prev) => ({
        cameraId: selectedCamera.id,
        task,
        seq: (prev?.seq ?? 0) + 1,
      }));
    }
    if (onSelectTask) {
      onSelectTask(task, trigger);
      return;
    }
    if (task === 'regions') {
      open('regions', selectedCamera.id, trigger);
      return;
    }
    if (task === 'ppe') {
      onOpenPpePolicy?.();
    }
  };

  useEffect(() => {
    if (!effectiveScrollRequest || !activeTask) return;
    if (
      effectiveScrollRequest.cameraId !== selectedCamera.id ||
      effectiveScrollRequest.task !== activeTask
    ) {
      return;
    }
    const scrollKey = `${effectiveScrollRequest.cameraId}:${effectiveScrollRequest.task}:${effectiveScrollRequest.seq}`;
    if (handledScrollKeyRef.current === scrollKey) return;
    const stepBodyEl = stepItemRefs.current[activeTask];
    const scrollTarget = hasStepBodies && tabBarRef.current ? tabBarRef.current : stepBodyEl;
    if (!scrollTarget) return;
    handledScrollKeyRef.current = scrollKey;
    const didScroll = scrollStepIntoViewIfObscured(scrollTarget);
    if (
      !didScroll ||
      typeof ResizeObserver !== 'function' ||
      scrollTarget.getBoundingClientRect().top <= FIXED_HEADER_CLEARANCE_PX + 16
    ) {
      return;
    }
    let settled = false;
    let timerId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (settled) return;
      scrollStepIntoViewIfObscured(scrollTarget);
      if (scrollTarget.getBoundingClientRect().top <= FIXED_HEADER_CLEARANCE_PX + 16) {
        stopWatching();
      }
    });
    const stopWatching = () => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      window.removeEventListener('wheel', stopWatching, true);
      window.removeEventListener('touchstart', stopWatching, true);
      window.removeEventListener('pointerdown', stopWatching, true);
      window.removeEventListener('keydown', stopWatching, true);
    };
    observer.observe(scrollTarget);
    if (stepBodyEl && stepBodyEl !== scrollTarget) {
      observer.observe(stepBodyEl);
    }
    window.addEventListener('wheel', stopWatching, { passive: true, capture: true });
    window.addEventListener('touchstart', stopWatching, { passive: true, capture: true });
    window.addEventListener('pointerdown', stopWatching, { passive: true, capture: true });
    window.addEventListener('keydown', stopWatching, { passive: true, capture: true });
    timerId = window.setTimeout(stopWatching, STEP_SCROLL_SETTLE_MS);
    return stopWatching;
  }, [activeTask, effectiveScrollRequest, hasStepBodies, selectedCamera.id]);

  const targetActionLabelKey: keyof typeof en | null =
    guidance?.targetActionLabelKey ??
    (guidance?.targetTask === 'source'
      ? 'cameraSetup.navGoSource'
      : guidance?.targetTask === 'regions'
        ? 'cameraSetup.navGoRegions'
        : guidance?.targetTask === 'ppe'
          ? 'cameraSetup.navGoPpe'
          : null);

  const isDraftSaving = Boolean(regionDraft?.saving || ppeDraft?.saving);

  const hasAnyStepBody = Boolean(stepBodies?.source || stepBodies?.regions || stepBodies?.ppe);
  const showStepsContainer = Boolean(
    showTaskSwitcher || hasAnyStepBody || (!isSelectedActive && disabledStageSlot),
  );

  // Keep fixed step slots mounted across ACTIVE <-> INACTIVE background refreshes so
  // open PPE drafts and source probes never lose React component state.
  let stepCounter = 0;
  const sourceNumber = hasSourceTask ? ++stepCounter : 0;
  const regionsNumber = canManageCameras ? ++stepCounter : 0;
  const ppeNumber = onOpenPpePolicy ? stepCounter + 1 : 0;

  const guidedSteps: Array<{
    key: CameraWorkspaceTask;
    number: number;
    showHeader: boolean;
    testId: string;
    label: string;
    ariaLabel: string;
    helpKey: 'cameraSetup.sourceHelp' | 'cameraSetup.regionHelp' | 'cameraSetup.ppeHelp';
    draft?: { dirty: boolean; saving: boolean };
    body?: ReactNode;
  }> = [
    {
      key: 'source',
      number: sourceNumber,
      showHeader: Boolean(showTaskSwitcher && hasSourceTask),
      testId: 'camera-workspace-tab-source',
      label: t('cameraSetup.tabSource'),
      ariaLabel: t('cameraSetup.tabSource'),
      helpKey: 'cameraSetup.sourceHelp',
      body: stepBodies?.source,
    },
    {
      key: 'regions',
      number: regionsNumber,
      showHeader: Boolean(showTaskSwitcher && canManageCameras),
      testId: 'camera-workspace-tab-regions',
      label: t('cameraSetup.tabRegions'),
      ariaLabel: t('cameraSetup.editSelectedRegions', { code: selectedCamera.code }),
      helpKey: 'cameraSetup.regionHelp',
      draft: regionDraft,
      body: stepBodies?.regions,
    },
    {
      key: 'ppe',
      number: ppeNumber,
      showHeader: Boolean(showTaskSwitcher && onOpenPpePolicy),
      testId: 'selected-camera-open-ppe',
      label: t('cameraSetup.tabPpe'),
      ariaLabel: t('cameraSetup.configureSelectedPpe', { code: selectedCamera.code }),
      helpKey: 'cameraSetup.ppeHelp',
      draft: ppeDraft,
      body: stepBodies?.ppe,
    },
  ];
  const visibleHeaderSteps = guidedSteps.filter((step) => step.showHeader);

  if (!guidance && !showStepsContainer) {
    return null;
  }

  return (
    <div className="min-w-0">
      {guidance && (isSelectedActive || !disabledStageSlot) && (
        <div
          className={
            showStepsContainer
              ? 'border-b border-slate-200/80 px-3 py-1.5 sm:px-3.5'
              : 'px-3 py-1.5 sm:px-3.5'
          }
        >
          <div
            data-testid="camera-setup-nav-guidance"
            data-nav-state={guidance.state}
            data-draft-resume-task={guidance.draftResumeTask}
            className={
              guidance.draftResumeTask
                ? 'flex flex-col gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs text-white sm:flex-row sm:items-center sm:justify-between sm:gap-3'
                : guidance.state === 'blocked'
                  ? 'flex flex-col gap-2 rounded-lg bg-amber-50/75 px-3 py-2 text-xs text-amber-950 ring-1 ring-inset ring-amber-200/80 sm:flex-row sm:items-center sm:justify-between sm:gap-3'
                  : hasStepBodies
                    ? 'flex min-w-0 items-center gap-2 py-0.5 text-xs text-slate-500'
                    : 'flex flex-col gap-2 rounded-lg bg-slate-50/90 px-3 py-2 text-xs text-slate-800 ring-1 ring-inset ring-slate-200/90 sm:flex-row sm:items-center sm:justify-between sm:gap-3'
            }
          >
            <div className="flex min-w-0 items-start gap-2">
              {guidance.draftResumeTask ? (
                <span
                  aria-hidden="true"
                  className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-400"
                />
              ) : guidance.state === 'blocked' ? (
                <IconAlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
              ) : (
                <span
                  aria-hidden="true"
                  className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                    hasStepBodies ? 'bg-slate-400' : 'bg-slate-900'
                  }`}
                />
              )}
              <p
                className={`min-w-0 leading-snug [overflow-wrap:anywhere] ${
                  hasStepBodies && !guidance.draftResumeTask && guidance.state !== 'blocked'
                    ? 'font-normal text-slate-600'
                    : 'font-medium'
                }`}
              >
                {t(guidance.messageKey, { code: selectedCamera.code })}
              </p>
            </div>
            {parkedTask && (
              <button
                type="button"
                className="min-h-11 shrink-0 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-slate-900 sm:min-h-9"
                onClick={(event) => triggerTask(parkedTask, event.currentTarget)}
              >
                {t(
                  parkedTask === 'ppe'
                    ? 'cameraSetup.navResumePpeBtn'
                    : 'cameraSetup.navResumeRegionsBtn',
                )}
              </button>
            )}
            {guidance.targetTask && targetActionLabelKey && (
              <button
                type="button"
                data-testid="camera-setup-nav-next-btn"
                className={
                  guidance.draftResumeTask
                    ? 'inline-flex min-h-11 w-full shrink-0 cursor-pointer items-center justify-center rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:min-h-8 sm:w-auto'
                    : 'inline-flex min-h-11 w-full shrink-0 cursor-pointer items-center justify-center rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:min-h-8 sm:w-auto'
                }
                onClick={(event) => triggerTask(guidance.targetTask!, event.currentTarget)}
              >
                <span>{t(targetActionLabelKey)}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {showStepsContainer && (
        <div className="w-full min-w-0 rounded-b-xl bg-white">
          {showTaskSwitcher && (
            <div
              ref={tabBarRef}
              role="list"
              aria-label={t('cameraSetup.workspaceTabsLabel')}
              data-testid="camera-setup-task-tabs"
              data-tour-anchor="camera-setup-regions"
              className="grid w-full min-w-0 max-w-full grid-cols-3 scroll-mt-20 border-b border-slate-200/90 bg-slate-50/45 sm:flex sm:items-stretch sm:gap-1 sm:overflow-x-auto sm:px-3.5"
            >
              {visibleHeaderSteps.map((step) => {
                const isActive = activeTask === step.key;
                const isDirtyOrSaving = Boolean(step.draft?.dirty || step.draft?.saving);
                const isNavAttention = guidance?.attentionTask === step.key;
                const evidenceState: CameraGuidedStepEvidenceState =
                  step.key === 'source'
                    ? (stepEvidence?.source ?? 'unknown')
                    : step.key === 'regions'
                      ? (stepEvidence?.regions?.state ?? 'unknown')
                      : (stepEvidence?.ppe?.state ?? 'unknown');
                const regionActiveCount =
                  step.key === 'regions' ? stepEvidence?.regions?.activeCount : undefined;
                const isStepAttention = Boolean(isNavAttention || evidenceState === 'attention');
                // Never infer individual step completion from global LOADED alone: require explicit per-step evidence.
                const isConfigured = Boolean(
                  !isDirtyOrSaving && !isStepAttention && evidenceState === 'configured',
                );
                const isNotConfigured = Boolean(
                  !isDirtyOrSaving && !isStepAttention && evidenceState === 'not-configured',
                );
                const stepStatusAttr = isDirtyOrSaving
                  ? 'dirty'
                  : isStepAttention
                    ? 'attention'
                    : isConfigured
                      ? 'configured'
                      : isNotConfigured
                        ? 'not-configured'
                        : 'neutral';
                const numberTone = isActive
                  ? 'bg-[#0F172A] text-white'
                  : isDirtyOrSaving || isStepAttention
                    ? 'bg-amber-100 text-amber-950 ring-1 ring-inset ring-amber-300'
                    : isConfigured
                      ? 'bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200'
                      : 'bg-slate-200/80 text-slate-700';

                const configuredLabel =
                  step.key === 'source'
                    ? t('cameraSetup.stepStatusConnected')
                    : step.key === 'regions' &&
                        typeof regionActiveCount === 'number' &&
                        regionActiveCount > 0
                      ? t('cameraSetup.stepStatusSavedCount', { count: regionActiveCount })
                      : t('cameraSetup.stepStatusSaved');
                const notConfiguredLabel =
                  step.key === 'regions'
                    ? t('cameraSetup.stepStatusNoAreas')
                    : step.key === 'ppe'
                      ? t('cameraSetup.stepStatusNotSet')
                      : t('cameraSetup.stepStatusNotConnected');

                return (
                  <div
                    key={step.key}
                    ref={
                      !hasStepBodies
                        ? (node) => {
                            stepItemRefs.current[step.key] = node;
                          }
                        : undefined
                    }
                    role="listitem"
                    data-testid={!hasStepBodies ? `camera-guided-step-${step.key}` : undefined}
                    data-step-active={!hasStepBodies ? (isActive ? 'true' : 'false') : undefined}
                    className="min-w-0 sm:shrink-0 scroll-mt-20"
                  >
                    <button
                      type="button"
                      data-testid={step.testId}
                      data-tour-anchor={
                        hasStepBodies && step.key === 'ppe' ? 'camera-setup-ppe-policy' : undefined
                      }
                      data-tab-attention={isNavAttention ? 'true' : undefined}
                      data-step-status={stepStatusAttr}
                      aria-label={step.ariaLabel}
                      aria-describedby={`${taskId}-${step.key}`}
                      aria-pressed={isActive}
                      aria-expanded={hasStepBodies ? isActive : undefined}
                      className={`-mb-px flex w-full sm:w-auto min-h-11 sm:min-h-[42px] min-w-0 cursor-pointer flex-col sm:flex-row items-center justify-center sm:justify-start gap-1 sm:gap-2 border-b-2 px-1.5 sm:px-3 py-1.5 sm:py-2 text-center sm:text-left text-[11px] sm:text-[13px] leading-tight transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-slate-900 ${
                        isActive
                          ? 'border-[#0F172A] font-semibold text-slate-950 bg-white sm:bg-transparent'
                          : 'border-transparent font-medium text-slate-600 hover:border-slate-300 hover:text-slate-950'
                      }`}
                      onClick={(event) => triggerTask(step.key, event.currentTarget)}
                    >
                      <span
                        data-testid={`camera-workspace-step-${step.key}`}
                        aria-hidden="true"
                        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold tabular-nums ${numberTone}`}
                      >
                        {step.number}
                      </span>
                      <span className="min-w-0 max-w-full break-words sm:whitespace-nowrap">
                        {step.label}
                      </span>
                      {isDirtyOrSaving ? (
                        <span
                          role="status"
                          className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-950"
                        >
                          {t(
                            step.draft?.saving
                              ? 'cameraSetup.taskSaving'
                              : 'cameraSetup.taskUnsaved',
                          )}
                        </span>
                      ) : isStepAttention ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 ring-1 ring-inset ring-amber-200/80">
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                          />
                          <span className="hidden sm:inline">
                            {t('cameraSetup.navTabAttention')}
                          </span>
                        </span>
                      ) : isConfigured ? (
                        <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 ring-1 ring-inset ring-emerald-200/70">
                          <span
                            aria-hidden="true"
                            className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600"
                          />
                          <span>{configuredLabel}</span>
                        </span>
                      ) : isNotConfigured ? (
                        <span className="hidden sm:inline-flex items-center rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                          <span>{notConfiguredLabel}</span>
                        </span>
                      ) : null}
                      <span id={`${taskId}-${step.key}`} className="sr-only">
                        {t(step.helpKey)}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {!isSelectedActive && disabledStageSlot ? (
            <div className="border-b border-slate-200/80 px-3 py-2.5 sm:px-4">
              <div className="rounded-lg border border-amber-200/80 bg-amber-50/45 px-3 py-2.5 space-y-1.5">
                {disabledStageSlot}
                {guidance && (
                  <p
                    data-testid="camera-setup-nav-guidance"
                    data-nav-state={guidance.state}
                    className="flex items-start gap-1.5 text-xs text-amber-900/90 leading-snug"
                  >
                    <IconAlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {t(guidance.messageKey, { code: selectedCamera.code })}
                    </span>
                  </p>
                )}
              </div>
            </div>
          ) : null}

          {hasStepBodies &&
            guidedSteps.map((step) => {
              if (!step.showHeader && !step.body) return null;
              const isActive = step.showHeader && activeTask === step.key;
              const headerIndex = visibleHeaderSteps.findIndex((item) => item.key === step.key);
              const nextStep = headerIndex >= 0 ? visibleHeaderSteps[headerIndex + 1] : undefined;
              const showNextStepAction = Boolean(
                isActive &&
                nextStep &&
                !(step.key === 'regions' && stepBodies?.regionsHasInlineFooter) &&
                (nextStep.key === 'regions' || nextStep.key === 'ppe'),
              );
              const panelHidden = Boolean(
                isSelectedActive &&
                step.showHeader &&
                !isActive &&
                (activeTask !== null || step.key !== 'ppe' || hasSourceTask),
              );

              return (
                <div
                  key={step.key}
                  ref={(node) => {
                    stepItemRefs.current[step.key] = node;
                  }}
                  hidden={panelHidden}
                  data-testid={step.showHeader ? `camera-guided-step-${step.key}` : undefined}
                  data-step-active={step.showHeader ? (isActive ? 'true' : 'false') : undefined}
                  className="min-w-0 scroll-mt-20 last:rounded-b-xl"
                >
                  {step.body}
                  {showNextStepAction && nextStep && (
                    <div className="flex items-center justify-end border-t border-slate-100 bg-slate-50/40 px-3.5 py-2">
                      <button
                        type="button"
                        data-testid={`camera-step-next-${nextStep.key}`}
                        disabled={isDraftSaving}
                        className="scroll-mb-36 sm:scroll-mb-24 inline-flex min-h-11 sm:min-h-8 cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-800 transition-colors hover:border-slate-400 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={(event) => triggerTask(nextStep.key, event.currentTarget)}
                      >
                        {t(
                          nextStep.key === 'regions'
                            ? 'cameraSetup.stepNextRegions'
                            : 'cameraSetup.stepNextPpe',
                          { step: nextStep.number },
                        )}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}

const STAGE_KEYS = [
  ['cameraSetup.stage1Title', 'cameraSetup.stage1Body'],
  ['cameraSetup.stage2Title', 'cameraSetup.stage2Body'],
  ['cameraSetup.stage3Title', 'cameraSetup.stage3Body'],
  ['cameraSetup.stage4Title', 'cameraSetup.stage4Body'],
] as const;

export function CameraSetupStageCards() {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  return (
    <div data-testid="camera-setup-stages-disclosure" className="min-w-0 text-sm text-slate-700">
      <p className="mb-2.5 text-sm font-semibold text-slate-900">
        {t('cameraSetup.stagesDisclosureLabel')}
      </p>
      <ul
        aria-label={t('cameraSetup.stagesDisclosureLabel')}
        className="grid gap-2.5 sm:grid-cols-2"
      >
        {STAGE_KEYS.map(([titleKey, bodyKey]) => (
          <li
            key={titleKey}
            className="min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5"
          >
            <p className="break-words [overflow-wrap:anywhere] text-sm font-semibold text-slate-900">
              {t(titleKey)}
            </p>
            <p className="mt-1 break-words [overflow-wrap:anywhere] text-xs leading-5 text-slate-600">
              {t(bodyKey)}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CameraSetupRowMetadata(props: {
  row: CameraResponse;
  isEnabled: boolean;
  showTechnicalDetails?: boolean;
}) {
  const { row, isEnabled, showTechnicalDetails = true } = props;
  const { t } = useTranslation(SAFETY_NAMESPACE);
  return (
    <div className="min-w-0 space-y-1 text-sm text-slate-600">
      <dl className="min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <div className="inline-flex items-center gap-1.5">
          <dt className="sr-only">{t('cameraSetup.statusLabel')}</dt>
          <dd
            className={`inline-flex items-center gap-1.5 text-xs font-medium ${
              isEnabled ? 'text-emerald-800' : 'text-slate-600'
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${
                isEnabled ? 'bg-emerald-600' : 'bg-slate-400'
              }`}
            />
            {t(isEnabled ? 'cameraSetup.enabled' : 'cameraSetup.disabled')}
          </dd>
        </div>
        {row.type === 'GATE' && (
          <div className="inline-flex items-center">
            <dd
              data-testid="camera-row-type-gate"
              className="inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700"
            >
              {t('cameraSetup.gateBadge')}
            </dd>
          </div>
        )}
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <div className="min-w-0 inline-flex items-baseline gap-1">
          <dt className="sr-only">{t('cameraSetup.codeLabel')}</dt>
          <dd className="min-w-0 max-w-full break-all font-mono text-xs font-semibold tabular-nums text-slate-800">
            {row.code}
          </dd>
        </div>
        <span aria-hidden="true" className="text-slate-300">
          ·
        </span>
        <div className="inline-flex items-baseline gap-1 text-xs text-slate-500">
          <dt className="sr-only">{t('cameraSetup.revisionLabel')}</dt>
          <dd className="font-mono text-xs font-semibold tabular-nums text-slate-700">
            v{row.configurationVersion}
          </dd>
        </div>
      </dl>
      {showTechnicalDetails && (
        <details className="min-w-0 text-[11px] text-slate-500">
          <summary className="inline-flex min-h-6 cursor-pointer select-none items-center gap-1 rounded-md py-0.5 text-[11px] font-medium text-slate-500 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
            <span>{t('cameraSetup.technicalSourceDetails')}</span>
          </summary>
          <dl className="mt-1 min-w-0">
            <div
              data-testid="camera-row-source-id"
              className="min-w-0 max-w-full inline-flex items-center gap-1.5 text-xs text-slate-600"
            >
              <dt>{t('cameraSetup.field.externalId')}:</dt>
              <dd className="min-w-0 max-w-full break-all font-mono font-semibold text-slate-800">
                {row.externalId}
              </dd>
            </div>
          </dl>
        </details>
      )}
    </div>
  );
}

function LiveMonitoringStrip({
  selectedCamera,
  monitorQuery,
  canManageCameras,
  compact,
  inline = false,
}: {
  selectedCamera: CameraResponse;
  monitorQuery: string;
  canManageCameras: boolean;
  compact: boolean;
  inline?: boolean;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const buttonGroupClass = inline
    ? 'grid w-full grid-cols-2 shrink-0 items-stretch divide-x divide-slate-200 overflow-hidden rounded-lg border border-slate-200/90 bg-slate-50/60 sm:inline-flex sm:w-auto'
    : compact
      ? 'grid w-full grid-cols-2 shrink-0 items-stretch divide-x divide-slate-200 overflow-hidden rounded-lg border border-slate-300 bg-white sm:inline-flex sm:w-auto'
      : 'inline-flex shrink-0 items-stretch divide-x divide-slate-200 overflow-hidden rounded-lg border border-slate-300 bg-white';
  const monitorLinkClass = inline
    ? 'inline-flex min-h-10 sm:min-h-8 max-w-full items-center justify-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-white hover:text-slate-950 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-slate-900 whitespace-nowrap text-center'
    : 'inline-flex min-h-11 sm:min-h-8 max-w-full items-center justify-center px-3 py-1.5 text-xs font-semibold text-slate-900 transition-colors hover:bg-slate-100/80 hover:text-slate-950 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-slate-900 whitespace-normal text-center';

  if (inline) {
    return (
      <div
        data-testid="camera-setup-live-monitoring"
        className="flex min-w-0 w-full items-center gap-1.5 sm:w-auto"
      >
        <IconEye
          className="hidden sm:block h-3.5 w-3.5 shrink-0 text-slate-400"
          aria-hidden="true"
        />
        <span className="sr-only">
          {t('cameraSetup.liveMonitoringTitle')} — {t('cameraSetup.liveMonitoringHint')}
        </span>
        {canManageCameras ? (
          <nav
            aria-label={t('cameraSetup.monitor')}
            data-testid="selected-camera-monitor-nav"
            className={buttonGroupClass}
          >
            <Link className={monitorLinkClass} to={`/ppe?${monitorQuery}`}>
              <span>{t('cameraSetup.monitorPpe')}</span>
            </Link>
            <Link className={monitorLinkClass} to={`/zones?${monitorQuery}`}>
              <span>{t('cameraSetup.monitorZones')}</span>
            </Link>
          </nav>
        ) : (
          <nav aria-label={t('cameraSetup.monitor')} className={buttonGroupClass}>
            <Link
              data-testid="selected-camera-monitor-ppe"
              className={monitorLinkClass}
              to={`/ppe?${monitorQuery}`}
            >
              <span>{t('cameraSetup.openSelectedMonitorPpe', { code: selectedCamera.code })}</span>
            </Link>
            <Link
              data-testid="selected-camera-monitor-zones"
              className={monitorLinkClass}
              to={`/zones?${monitorQuery}`}
            >
              <span>
                {t('cameraSetup.openSelectedMonitorZones', { code: selectedCamera.code })}
              </span>
            </Link>
          </nav>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="camera-setup-live-monitoring"
      className={
        compact
          ? 'flex min-w-0 items-center justify-between gap-2 bg-slate-50/60 px-3 py-1.5 sm:flex-nowrap sm:gap-3 sm:px-3.5 sm:py-2'
          : 'flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3'
      }
    >
      <div
        className={
          compact
            ? 'hidden sm:flex min-w-0 items-start gap-2'
            : 'flex min-w-0 items-center gap-2 sm:items-start'
        }
      >
        <IconEye className="h-4 w-4 shrink-0 text-slate-600 sm:mt-0.5" />
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-semibold text-slate-950">
            {t('cameraSetup.liveMonitoringTitle')}
          </p>
          <p
            className={
              compact
                ? 'sr-only'
                : 'min-w-0 break-words [overflow-wrap:anywhere] text-xs leading-relaxed text-slate-600'
            }
          >
            {t('cameraSetup.liveMonitoringHint')}
          </p>
        </div>
      </div>
      {compact && (
        <span className="sr-only sm:hidden">
          {t('cameraSetup.liveMonitoringTitle')} — {t('cameraSetup.liveMonitoringHint')}
        </span>
      )}

      {compact && canManageCameras ? (
        <nav
          aria-label={t('cameraSetup.monitor')}
          data-testid="selected-camera-monitor-nav"
          className={buttonGroupClass}
        >
          <Link className={monitorLinkClass} to={`/ppe?${monitorQuery}`}>
            <span>{t('cameraSetup.monitorPpe')}</span>
          </Link>
          <Link className={monitorLinkClass} to={`/zones?${monitorQuery}`}>
            <span>{t('cameraSetup.monitorZones')}</span>
          </Link>
        </nav>
      ) : (
        <nav aria-label={t('cameraSetup.monitor')} className={buttonGroupClass}>
          <Link
            data-testid="selected-camera-monitor-ppe"
            className={monitorLinkClass}
            to={`/ppe?${monitorQuery}`}
          >
            <span>{t('cameraSetup.openSelectedMonitorPpe', { code: selectedCamera.code })}</span>
          </Link>
          <Link
            data-testid="selected-camera-monitor-zones"
            className={monitorLinkClass}
            to={`/zones?${monitorQuery}`}
          >
            <span>{t('cameraSetup.openSelectedMonitorZones', { code: selectedCamera.code })}</span>
          </Link>
        </nav>
      )}
    </div>
  );
}

export interface CameraSetupContextBarProps {
  siteId?: string;
  siteCode?: string;
  siteName?: string;
  rows: CameraResponse[];
  selectedCamera: CameraResponse | null;
  canManageCameras: boolean;
  catalogUnavailable?: boolean;
  canOpenMonitoring: boolean;
  open: CameraSetupOpenHandler;
  onSelectCamera?: (cameraId: string, trigger?: HTMLElement) => void;
  onOpenPpePolicy?: () => void;
  statusContext?: CameraApplicationStatusContext;
  compact?: boolean;
  hasSourceTask?: boolean;
  activeTask?: CameraWorkspaceTask | null;
  regionDraft?: { dirty: boolean; saving: boolean };
  ppeDraft?: { dirty: boolean; saving: boolean };
  onSelectTask?: (task: CameraWorkspaceTask, trigger?: HTMLButtonElement) => void;
  applySlot?: ReactNode;
  hasExternalApplyBar?: boolean;
  diagnosticsSlot?: ReactNode;
  disabledStageSlot?: ReactNode;
  stepBodies?: CameraGuidedStepBodies;
  stepEvidence?: CameraGuidedStepEvidence;
  stepScrollRequest?: CameraStepScrollRequest | null;
}

function CompactSelectedCameraStatusGate({
  selectedCamera,
  statusContext,
  children,
}: {
  selectedCamera: CameraResponse;
  statusContext: CameraApplicationStatusContext;
  children: (isHealthyLoaded: boolean, result: CameraApplicationStatusResult) => ReactNode;
}) {
  const statusResult = useCameraApplicationStatus(selectedCamera, statusContext);
  const scopeKey = JSON.stringify([
    statusContext.setupKey,
    statusContext.siteId,
    selectedCamera.id,
    selectedCamera.configurationVersion,
    statusContext.enabled,
  ]);
  const viewValidity = statusResult.verifiedPayload?.status.viewValidity;
  const currentlyHealthy = Boolean(
    statusResult.canQuery &&
    statusResult.verifiedPayload &&
    statusResult.effectiveState === 'LOADED' &&
    !statusResult.query.isError &&
    !statusResult.query.isPending &&
    !statusResult.query.isFetching &&
    viewValidity !== 'NEEDS_REVALIDATION' &&
    viewValidity !== 'UNAVAILABLE',
  );
  const isSettledUnhealthy = Boolean(
    !statusResult.canQuery ||
    statusResult.query.isError ||
    (!statusResult.query.isFetching && !statusResult.query.isPending && !currentlyHealthy),
  );
  const [latchedHealthyScope, setLatchedHealthyScope] = useState<string | null>(null);

  let nextLatchedScope = latchedHealthyScope;
  if (latchedHealthyScope !== null && latchedHealthyScope !== scopeKey) {
    nextLatchedScope = null;
  }
  if (currentlyHealthy) {
    nextLatchedScope = scopeKey;
  } else if (isSettledUnhealthy) {
    nextLatchedScope = null;
  }
  if (nextLatchedScope !== latchedHealthyScope) {
    setLatchedHealthyScope(nextLatchedScope);
  }

  const isHealthyLoaded = currentlyHealthy || nextLatchedScope === scopeKey;
  return <>{children(isHealthyLoaded, statusResult)}</>;
}

export function CameraSetupContextBar({
  siteId,
  siteCode,
  siteName,
  rows,
  selectedCamera,
  canManageCameras,
  catalogUnavailable = false,
  canOpenMonitoring,
  open,
  onSelectCamera,
  onOpenPpePolicy,
  statusContext,
  compact = false,
  hasSourceTask = false,
  activeTask = null,
  regionDraft,
  ppeDraft,
  onSelectTask,
  applySlot,
  hasExternalApplyBar = false,
  diagnosticsSlot,
  disabledStageSlot,
  stepBodies,
  stepEvidence,
  stepScrollRequest,
}: CameraSetupContextBarProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const taskId = useId();
  const isNarrow = useIsNarrowViewport();
  const activeCount = rows.filter((row) => row.status === 'ACTIVE').length;
  const inactiveCount = rows.length - activeCount;
  const siteBadge = siteCode && siteName ? `${siteCode} · ${siteName}` : (siteName ?? siteCode);
  const isSelectedActive = selectedCamera?.status === 'ACTIVE';
  const isSelectedGate = selectedCamera?.type === 'GATE';
  const isDraftSaving = Boolean(ppeDraft?.saving || regionDraft?.saving);
  const selectedGateConfigHref =
    selectedCamera && isSelectedGate
      ? buildGateConfigurationHref(siteId || selectedCamera.siteId, selectedCamera.gateId)
      : '';
  const selectedMonitorQuery =
    siteId && selectedCamera && isSelectedActive && !isSelectedGate
      ? new URLSearchParams({ siteId, cameraId: selectedCamera.id }).toString()
      : '';

  if (compact) {
    const renderCompactSelectedCard = (
      isHealthyLoaded: boolean,
      snapshot?: CameraApplicationStatusResult,
    ) => {
      if (!selectedCamera) return null;
      const collapseMobileHealthy = Boolean(
        isNarrow && isSelectedActive && !isSelectedGate && isHealthyLoaded,
      );
      const diagnosticsDetailsBody = (
        <div className="space-y-2.5 text-xs leading-relaxed text-slate-600">
          {diagnosticsSlot}
          <div className="space-y-1.5 border-t border-slate-200/80 pt-2">
            <span
              data-testid="selected-camera-source-id"
              className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-slate-50 px-2 py-1 font-mono text-xs font-medium text-slate-700 break-all"
            >
              <span>{t('cameraSetup.field.externalId')}:</span>
              <span className="font-semibold text-slate-900">{selectedCamera.externalId}</span>
            </span>
            {siteBadge && rows.length > 0 && (
              <p className="font-medium text-slate-700">
                {siteBadge} ·{' '}
                {t('cameraSetup.catalogBreakdown', {
                  active: activeCount,
                  inactive: inactiveCount,
                })}
              </p>
            )}
            <p className="break-words [overflow-wrap:anywhere]">
              {t(
                canManageCameras
                  ? 'cameraSetup.revisionDistinctionDisclosure'
                  : 'cameraSetup.revisionDistinctionReadOnlyDisclosure',
              )}
            </p>
            <p className="break-words [overflow-wrap:anywhere]">
              {t(
                canManageCameras
                  ? 'cameraSetup.sourceIdDisclosure'
                  : 'cameraSetup.sourceIdReadOnlyDisclosure',
              )}
            </p>
            {canManageCameras && (
              <p className="break-words [overflow-wrap:anywhere]">
                {t(
                  isSelectedActive
                    ? 'cameraSetup.selectedActiveNext'
                    : 'cameraSetup.selectedInactiveNext',
                )}
              </p>
            )}
          </div>
        </div>
      );
      const hasInlineEnableStage = Boolean(!isSelectedActive && disabledStageSlot);
      const manageCameraButton = canManageCameras ? (
        <span
          data-tour-anchor={!isSelectedActive ? 'camera-setup-regions' : undefined}
          className="inline-flex"
        >
          <button
            type="button"
            disabled={isDraftSaving || catalogUnavailable}
            aria-label={t(
              isSelectedActive
                ? 'cameraSetup.editSelectedManage'
                : 'cameraSetup.enableSelectedManage',
              { code: selectedCamera.code },
            )}
            className={
              isSelectedActive || hasInlineEnableStage
                ? 'inline-flex min-h-9 sm:min-h-8 max-w-full items-center justify-center rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer whitespace-nowrap text-center'
                : 'inline-flex min-h-9 sm:min-h-8 max-w-full items-center justify-center rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer whitespace-nowrap text-center'
            }
            onClick={(event) => open('manage', selectedCamera.id, event.currentTarget)}
          >
            {t(
              isSelectedActive || hasInlineEnableStage
                ? 'cameraSetup.compactManageAction'
                : 'cameraSetup.compactEnableAction',
            )}
          </button>
        </span>
      ) : null;
      const appStatusSummaryNode =
        !isSelectedGate &&
        (snapshot ? (
          <CameraApplicationStatusContent
            camera={selectedCamera}
            status={snapshot}
            taskNavigation
            suppressPendingReason={Boolean(applySlot || hasExternalApplyBar)}
            suppressOptionalSetupDuplicates={Boolean(stepBodies)}
            onReviewRegions={
              canManageCameras && isSelectedActive && activeTask !== 'regions'
                ? (trigger) => {
                    if (onSelectTask) onSelectTask('regions', trigger);
                    else open('regions', selectedCamera.id, trigger);
                  }
                : undefined
            }
            onReviewSource={
              canManageCameras &&
              isSelectedActive &&
              hasSourceTask &&
              onSelectTask &&
              activeTask !== 'source'
                ? (trigger) => onSelectTask('source', trigger)
                : undefined
            }
            onReviewPpe={
              canManageCameras &&
              isSelectedActive &&
              Boolean(onOpenPpePolicy) &&
              activeTask !== 'ppe'
                ? (trigger) => {
                    if (onSelectTask) onSelectTask('ppe', trigger);
                    else onOpenPpePolicy?.();
                  }
                : undefined
            }
            compact
          />
        ) : (
          <div
            data-testid="camera-saved-config-summary"
            data-application-state="SAVED_METADATA_ONLY"
            className="min-w-0 space-y-0.5 border-t border-slate-100 pt-2 text-xs text-slate-600"
          >
            <p className="min-w-0 break-words [overflow-wrap:anywhere] font-semibold text-slate-900">
              {t('cameraSetup.savedConfigVersionStatus', {
                version: selectedCamera.configurationVersion,
              })}
            </p>
            <p className="min-w-0 break-words [overflow-wrap:anywhere] leading-relaxed text-slate-600">
              {t(
                canManageCameras
                  ? isSelectedActive
                    ? 'cameraSetup.savedMetadataOnlyActiveHint'
                    : 'cameraSetup.savedMetadataOnlyInactiveHint'
                  : isSelectedActive
                    ? 'cameraSetup.savedMetadataOnlyReadOnlyActiveHint'
                    : 'cameraSetup.savedMetadataOnlyReadOnlyInactiveHint',
              )}
            </p>
          </div>
        ));
      const hasCriticalAppStatus = Boolean(
        !snapshot ||
        snapshot.query.isError ||
        snapshot.effectiveState === 'REJECTED' ||
        snapshot.effectiveState === 'STALE' ||
        snapshot.verifiedPayload?.status.viewValidity === 'NEEDS_REVALIDATION' ||
        snapshot.verifiedPayload?.status.viewValidity === 'UNAVAILABLE',
      );
      const tuckAppStatusInDiagnostics = Boolean(
        !isSelectedGate &&
        snapshot &&
        !hasCriticalAppStatus &&
        ((hasExternalApplyBar && isSelectedActive) || (!isSelectedActive && disabledStageSlot)),
      );
      const inlineLiveMonitorNode =
        !isSelectedGate && canOpenMonitoring && Boolean(selectedMonitorQuery) ? (
          <LiveMonitoringStrip
            selectedCamera={selectedCamera}
            monitorQuery={selectedMonitorQuery}
            canManageCameras={canManageCameras}
            compact
            inline
          />
        ) : null;

      return (
        <div
          role="region"
          aria-label={t('cameraSetup.selectedHeading')}
          tabIndex={-1}
          data-tour-anchor="camera-setup-save"
          className="min-w-0 scroll-mt-20 rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
        >
          <div className="space-y-2 border-b border-slate-200/80 px-3 py-2.5 sm:px-4">
            {rows.length > 1 && onSelectCamera && (
              <div
                className={
                  collapseMobileHealthy
                    ? 'flex min-w-0 items-center gap-2 lg:hidden'
                    : 'flex min-w-0 items-center gap-2 border-b border-slate-100 pb-2 lg:hidden'
                }
              >
                <label
                  htmlFor="camera-setup-quick-select"
                  className="sr-only sm:not-sr-only shrink-0 text-xs font-semibold text-slate-700"
                >
                  {t('cameraSetup.chooseCamera')}
                </label>
                <div className="min-w-0 flex-1 overflow-hidden">
                  <SmartNativeSelect
                    id="camera-setup-quick-select"
                    data-testid="camera-setup-quick-select"
                    aria-label={t('cameraSetup.chooseCamera')}
                    disabled={isDraftSaving}
                    value={selectedCamera.id}
                    onChange={(event) => onSelectCamera(event.target.value, event.currentTarget)}
                    className="scroll-mt-28 [&_select]:scroll-mt-28 min-h-10 sm:min-h-9 h-auto w-full min-w-0 max-w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 hover:border-slate-300 focus-visible:border-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
                  >
                    {rows.map((row) => (
                      <option key={row.id} value={row.id}>
                        {`${row.name} (${row.code}${row.type === 'GATE' ? ` · ${t('cameraSetup.gateBadge')}` : ''} · ${t(row.status === 'ACTIVE' ? 'cameraSetup.enabled' : 'cameraSetup.disabled')})`}
                      </option>
                    ))}
                  </SmartNativeSelect>
                </div>
              </div>
            )}

            {collapseMobileHealthy ? (
              <>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <details
                    data-testid="camera-setup-mobile-healthy-details"
                    className="group min-w-0 flex-1 text-xs text-slate-700"
                  >
                    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-1 py-1 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900">
                      <span className="min-w-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-medium text-emerald-700 tabular-nums">
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600"
                        />
                        <span>
                          {t('cameraSetup.enabled')} · v{selectedCamera.configurationVersion}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span className="text-slate-700">
                          {t('cameraSetup.mobileHealthyApplied')}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-slate-500">
                        <span>{t('cameraSetup.mobileDetailsToggle')}</span>
                        <span
                          aria-hidden="true"
                          className="text-xs text-slate-400 transition-transform duration-150 group-open:rotate-180"
                        >
                          ▾
                        </span>
                      </span>
                    </summary>
                    <div className="mt-2 space-y-2.5 border-t border-slate-200/80 pt-2.5">
                      {manageCameraButton && (
                        <div className="flex flex-wrap items-center gap-2">
                          {manageCameraButton}
                        </div>
                      )}
                      {appStatusSummaryNode}
                      <div
                        data-testid="camera-setup-diagnostics-disclosure"
                        className="rounded-lg border border-slate-200/80 bg-slate-50/50 p-2.5"
                      >
                        {diagnosticsDetailsBody}
                      </div>
                    </div>
                  </details>
                  {inlineLiveMonitorNode}
                </div>
                {applySlot}
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-2">
                  <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p
                      title={`${selectedCamera.name} · ${selectedCamera.code}`}
                      className={`${
                        rows.length > 1 && onSelectCamera
                          ? 'hidden lg:inline-flex '
                          : 'inline-flex '
                      }min-w-0 max-w-full flex-wrap items-center gap-1.5 break-words [overflow-wrap:anywhere] text-[15px] sm:text-[17px] font-semibold tracking-tight text-slate-950 tabular-nums`}
                    >
                      {selectedCamera.name}
                      <span className="inline-flex items-center rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-slate-600">
                        {selectedCamera.code}
                      </span>
                    </p>
                    {isSelectedGate && (
                      <span
                        data-testid="selected-camera-type-gate"
                        className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700"
                      >
                        {t('cameraSetup.gateCameraBadge')}
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-medium tabular-nums ${
                        isSelectedActive ? 'text-emerald-700' : 'text-slate-500'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${
                          isSelectedActive ? 'bg-emerald-600' : 'bg-slate-400'
                        }`}
                      />
                      <span>
                        {t(isSelectedActive ? 'cameraSetup.enabled' : 'cameraSetup.disabled')} ·{' '}
                        <span className="hidden sm:inline">
                          {t('cameraSetup.savedVersionShort', {
                            version: selectedCamera.configurationVersion,
                          })}
                        </span>
                        <span className="sm:hidden">v{selectedCamera.configurationVersion}</span>
                      </span>
                    </span>
                  </div>

                  {inlineLiveMonitorNode && (
                    <div className="order-3 w-full sm:order-none sm:ml-auto sm:w-auto">
                      {inlineLiveMonitorNode}
                    </div>
                  )}

                  <div
                    className={`flex min-w-0 items-center gap-1.5 ${
                      inlineLiveMonitorNode ? 'ml-auto sm:ml-0' : 'ml-auto'
                    }`}
                  >
                    {isSelectedGate ? (
                      <Link
                        data-testid="selected-gate-camera-config-link"
                        className={CAMERA_BUTTON_STYLES.compactSecondary}
                        to={selectedGateConfigHref}
                      >
                        {t('cameraSetup.gateOpenConfigAction')}
                      </Link>
                    ) : (
                      <>
                        {manageCameraButton}
                        <details
                          data-testid="camera-setup-diagnostics-disclosure"
                          className="group relative min-w-0 text-xs text-slate-600"
                        >
                          <summary
                            aria-label={t('cameraSetup.diagnosticsDisclosure')}
                            className="inline-flex min-h-9 sm:min-h-8 cursor-pointer list-none items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2 py-1 font-medium text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
                          >
                            <span>{t('cameraSetup.compactDiagnosticsToggle')}</span>
                            <span
                              aria-hidden="true"
                              className="text-[11px] text-slate-400 transition-transform duration-150 group-open:rotate-180"
                            >
                              ▾
                            </span>
                          </summary>
                          <div className="absolute right-0 top-full z-40 mt-1.5 w-[min(calc(100vw-5.5rem),28rem)] max-h-[68vh] overflow-y-auto overscroll-contain min-w-0 space-y-2.5 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xl">
                            {tuckAppStatusInDiagnostics && appStatusSummaryNode}
                            {diagnosticsDetailsBody}
                          </div>
                        </details>
                      </>
                    )}
                  </div>
                </div>

                {!tuckAppStatusInDiagnostics && appStatusSummaryNode}

                {!isSelectedGate && applySlot}
              </>
            )}
          </div>

          {!isSelectedGate && (
            <CompactTaskNavBody
              effectiveState={snapshot?.effectiveState}
              effectiveReasonCode={snapshot?.effectiveReasonCode}
              viewValidity={snapshot?.verifiedPayload?.status.viewValidity}
              taskId={taskId}
              selectedCamera={selectedCamera}
              isSelectedActive={isSelectedActive}
              canManageCameras={canManageCameras}
              hasSourceTask={hasSourceTask}
              activeTask={activeTask}
              regionDraft={regionDraft}
              ppeDraft={ppeDraft}
              disabledStageSlot={disabledStageSlot}
              stepBodies={stepBodies}
              stepEvidence={stepEvidence}
              stepScrollRequest={stepScrollRequest}
              onSelectTask={onSelectTask}
              onOpenPpePolicy={onOpenPpePolicy}
              open={open}
            />
          )}
        </div>
      );
    };

    return (
      <div
        data-testid="camera-setup-sticky-header"
        className="min-w-0 space-y-2 bg-white text-sm text-slate-700 lg:pb-1"
      >
        {!canManageCameras && (
          <p className="min-w-0 break-words [overflow-wrap:anywhere] rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs leading-relaxed text-slate-700">
            {t('cameraSetup.scopeReadOnlyReason')}
          </p>
        )}

        {selectedCamera &&
          (!isSelectedGate && statusContext ? (
            <CompactSelectedCameraStatusGate
              selectedCamera={selectedCamera}
              statusContext={statusContext}
            >
              {renderCompactSelectedCard}
            </CompactSelectedCameraStatusGate>
          ) : (
            renderCompactSelectedCard(false)
          ))}
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-3 text-sm text-slate-700">
      <div className="min-w-0 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 pb-2.5">
        <div className="min-w-0 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
          {siteBadge && (
            <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] font-semibold text-slate-900">
              {siteBadge}
            </span>
          )}
          {siteBadge && rows.length > 0 && (
            <span aria-hidden="true" className="text-slate-300">
              ·
            </span>
          )}
          {rows.length > 0 && (
            <span className="inline-flex max-w-full items-center break-words font-medium tabular-nums text-slate-600">
              {t('cameraSetup.catalogBreakdown', { active: activeCount, inactive: inactiveCount })}
            </span>
          )}
        </div>
        <details className="group min-w-0 text-xs text-slate-600">
          <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
            <span>{t('cameraSetup.metadataDisclosureLabel')}</span>
            <span
              aria-hidden="true"
              className="text-xs text-slate-500 transition-transform duration-150 group-open:rotate-180"
            >
              ▾
            </span>
          </summary>
          <div className="mt-2 min-w-0 space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm leading-relaxed text-slate-600">
            <p className="break-words [overflow-wrap:anywhere]">
              {t(
                canManageCameras
                  ? 'cameraSetup.revisionDistinctionDisclosure'
                  : 'cameraSetup.revisionDistinctionReadOnlyDisclosure',
              )}
            </p>
            <p className="break-words [overflow-wrap:anywhere]">
              {t(
                canManageCameras
                  ? 'cameraSetup.sourceIdDisclosure'
                  : 'cameraSetup.sourceIdReadOnlyDisclosure',
              )}
            </p>
            {canManageCameras && !canOpenMonitoring && (
              <p className="break-words [overflow-wrap:anywhere]">
                {t('cameraSetup.scopeManagerReason')}
              </p>
            )}
          </div>
        </details>
      </div>

      {!canManageCameras && (
        <p className="min-w-0 break-words [overflow-wrap:anywhere] rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-2.5 text-sm leading-relaxed text-slate-700">
          {t('cameraSetup.scopeReadOnlyReason')}
        </p>
      )}

      {selectedCamera && (
        <div
          role="region"
          aria-label={t('cameraSetup.selectedHeading')}
          data-tour-anchor="camera-setup-save"
          className={`min-w-0 flex flex-col justify-between gap-3.5 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 border-l-[3px] ${
            isSelectedActive ? 'border-l-[#0F172A]' : 'border-l-slate-400'
          }`}
        >
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <p className="text-xs font-medium text-slate-500">
                  {t('cameraSetup.selectedHeading')}
                </p>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 text-sm font-semibold tabular-nums ${
                    isSelectedActive ? 'text-emerald-800' : 'text-slate-600'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rounded-full ${
                      isSelectedActive ? 'bg-emerald-600' : 'bg-slate-400'
                    }`}
                  />
                  {t(isSelectedActive ? 'cameraSetup.enabled' : 'cameraSetup.disabled')} · v
                  {selectedCamera.configurationVersion}
                </span>
              </div>
              {rows.length > 1 && onSelectCamera && (
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  <label
                    htmlFor="camera-setup-quick-select"
                    className="text-sm font-medium text-slate-700"
                  >
                    {t('cameraSetup.chooseCamera')}
                  </label>
                  <SmartNativeSelect
                    id="camera-setup-quick-select"
                    data-testid="camera-setup-quick-select"
                    aria-label={t('cameraSetup.chooseCamera')}
                    value={selectedCamera.id}
                    onChange={(event) => onSelectCamera(event.target.value)}
                    className="min-h-10 min-w-0 max-w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-900 hover:border-slate-400 focus-visible:border-[#0F172A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]"
                  >
                    {rows.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name} ({row.code})
                      </option>
                    ))}
                  </SmartNativeSelect>
                </div>
              )}
            </div>

            <div className="min-w-0 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p
                title={`${selectedCamera.name} · ${selectedCamera.code}`}
                className="min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-lg font-bold tracking-tight text-slate-950 tabular-nums"
              >
                {`${selectedCamera.name} · ${selectedCamera.code}`}
              </p>
              <details className="min-w-0 text-xs text-slate-600">
                <summary className="inline-flex min-h-7 cursor-pointer select-none items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]">
                  <span>{t('cameraSetup.technicalSourceDetails')}</span>
                </summary>
                <div className="mt-1">
                  <span
                    data-testid="selected-camera-source-id"
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs font-medium text-slate-700 break-all"
                  >
                    <span>{t('cameraSetup.field.externalId')}:</span>
                    <span className="font-semibold text-slate-900">
                      {selectedCamera.externalId}
                    </span>
                  </span>
                </div>
              </details>
            </div>

            {!isSelectedGate &&
              (statusContext ? (
                <CameraApplicationStatusSummary
                  camera={selectedCamera}
                  context={statusContext}
                  onReviewRegions={
                    canManageCameras && isSelectedActive
                      ? (trigger) => open('regions', selectedCamera.id, trigger)
                      : undefined
                  }
                  onReviewPpe={
                    canManageCameras && isSelectedActive && Boolean(onOpenPpePolicy)
                      ? () => onOpenPpePolicy?.()
                      : undefined
                  }
                />
              ) : (
                <div
                  data-testid="camera-saved-config-summary"
                  data-application-state="SAVED_METADATA_ONLY"
                  className="mt-2 min-w-0 space-y-1 border-t border-slate-200 pt-3 text-sm text-slate-700"
                >
                  <p className="min-w-0 break-words [overflow-wrap:anywhere] font-semibold text-slate-900">
                    {t('cameraSetup.savedConfigVersionStatus', {
                      version: selectedCamera.configurationVersion,
                    })}
                  </p>
                  <p className="min-w-0 break-words [overflow-wrap:anywhere] text-sm leading-relaxed text-slate-600">
                    {t(
                      canManageCameras
                        ? isSelectedActive
                          ? 'cameraSetup.savedMetadataOnlyActiveHint'
                          : 'cameraSetup.savedMetadataOnlyInactiveHint'
                        : isSelectedActive
                          ? 'cameraSetup.savedMetadataOnlyReadOnlyActiveHint'
                          : 'cameraSetup.savedMetadataOnlyReadOnlyInactiveHint',
                    )}
                  </p>
                </div>
              ))}

            {!isSelectedGate && canOpenMonitoring && Boolean(selectedMonitorQuery) && (
              <LiveMonitoringStrip
                selectedCamera={selectedCamera}
                monitorQuery={selectedMonitorQuery}
                canManageCameras={canManageCameras}
                compact={false}
              />
            )}

            {isSelectedGate ? (
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                <Link
                  data-testid="selected-gate-camera-config-link"
                  className={CAMERA_BUTTON_STYLES.primary}
                  to={selectedGateConfigHref}
                >
                  {t('cameraSetup.gateOpenConfigAction')}
                </Link>
              </div>
            ) : (
              canManageCameras && (
                <div
                  data-tour-anchor="camera-setup-regions"
                  className="flex min-w-0 max-w-full flex-wrap items-center gap-2 border-t border-slate-100 pt-3"
                >
                  {isSelectedActive ? (
                    <>
                      <button
                        type="button"
                        className={`${CAMERA_BUTTON_STYLES.primary} min-w-0 max-w-full break-words [overflow-wrap:anywhere] whitespace-normal text-left`}
                        onClick={(event) => open('regions', selectedCamera.id, event.currentTarget)}
                      >
                        {t('cameraSetup.editSelectedRegions', { code: selectedCamera.code })}
                      </button>
                      {onOpenPpePolicy && (
                        <button
                          type="button"
                          data-testid="selected-camera-open-ppe"
                          className={`${CAMERA_BUTTON_STYLES.secondary} min-w-0 max-w-full break-words [overflow-wrap:anywhere] whitespace-normal text-left`}
                          onClick={onOpenPpePolicy}
                        >
                          {t('cameraSetup.configureSelectedPpe', { code: selectedCamera.code })}
                        </button>
                      )}
                      <button
                        type="button"
                        className={`${CAMERA_BUTTON_STYLES.secondary} min-w-0 max-w-full break-words [overflow-wrap:anywhere] whitespace-normal text-left`}
                        onClick={(event) => open('manage', selectedCamera.id, event.currentTarget)}
                      >
                        {t('cameraSetup.editSelectedManage', { code: selectedCamera.code })}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className={`${CAMERA_BUTTON_STYLES.primary} min-w-0 max-w-full break-words [overflow-wrap:anywhere] whitespace-normal text-left`}
                      onClick={(event) => open('manage', selectedCamera.id, event.currentTarget)}
                    >
                      {t('cameraSetup.enableSelectedManage', { code: selectedCamera.code })}
                    </button>
                  )}
                </div>
              )
            )}

            {canManageCameras && !isSelectedGate && (
              <p className="min-w-0 max-w-3xl break-words [overflow-wrap:anywhere] text-sm leading-relaxed text-slate-600">
                {t(
                  isSelectedActive
                    ? 'cameraSetup.selectedActiveNext'
                    : 'cameraSetup.selectedInactiveNext',
                )}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
