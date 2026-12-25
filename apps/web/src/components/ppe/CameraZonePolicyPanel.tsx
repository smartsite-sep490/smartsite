import { ZoneAccessPolicyField } from './ZoneAccessPolicyField';
import { Dialog } from '../ui/Dialog';
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiError, type SmartSiteManagementClient, type ZoneResponse } from '@smartsite/api-client';
import { translate as tr } from '../../i18n';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { userErrorMessage } from '../../i18n/messages';
import { sanitizeSafetyQueryId } from '../safety-episodes/safetyUrlParams';

import {
  createWorkerLabel,
  isActionableParticipation,
  isActiveParticipation,
  isWindowActive,
  isContained,
  isExpiredParticipation,
  evaluateWorkerZoneAccessReadiness,
  scopeAccessSetupToZone,
} from '../access/permissions/zone-access-readiness';
import {
  IconAlertTriangle,
  IconCheck,
  IconClock,
  IconHardHat,
  IconRefresh,
  IconShield,
  IconUser,
  IconUsers,
  IconX,
} from '../icons';
import { SmartNativeSelect } from '../ui/SmartNativeSelect';

import { formatPpeLabel } from './zone-ppe-setup-helpers';
import { registerZonePpeSetupCopy } from './zone-ppe-setup-copy';

registerZonePpeSetupCopy();

const en = {
  'cameraZonePolicy.requirements': 'Access requirements',
  'cameraZonePolicy.contractorPermission': 'Contractor access',
  'cameraZonePolicy.assignment': 'Site assignment',
  'cameraZonePolicy.individual': 'Individual permission',
  'cameraZonePolicy.available': 'On file',
  'cameraZonePolicy.scheduled': 'Scheduled (not active yet)',
  'cameraZonePolicy.missing': 'Missing',
  'cameraZonePolicy.assignment.NONE': 'No assignment',
  'cameraZonePolicy.assignment.PENDING': 'Awaiting review',
  'cameraZonePolicy.assignment.SAFETY_REVIEWED': 'Awaiting approval',
  'cameraZonePolicy.assignment.APPROVED': 'Approved',
  'cameraZonePolicy.setupContractor': 'Set up contractor access',
  'cameraZonePolicy.reviewAssignment': 'Review assignments',
  'cameraZonePolicy.requestAssignment': 'Request site assignment',
  'cameraZonePolicy.noAccess': 'No active permission',
  'cameraZonePolicy.expiredWorker':
    'Individual access expired on {{date}}. Ask the contractor representative to renew it for this zone.',
  'cameraZonePolicy.noContractor': 'No contractor assigned. Check the worker profile first.',
  'cameraZonePolicy.noParticipation': 'Check contractor participation at this Site first.',
  'cameraZonePolicy.noParticipationManager':
    'Add this worker’s contractor in Site setup before granting Zone access.',
  'cameraZonePolicy.expiredParticipation':
    'Contractor participation for {{contractor}} at this Site has expired. Renew participation before granting access.',
  'cameraZonePolicy.scheduledParticipation':
    'Contractor participation for {{contractor}} at this Site starts in the future and is not active yet. Update participation dates in Site setup for immediate access.',
  'cameraZonePolicy.scheduledContractorPermission':
    'Contractor access for this Zone starts in the future and is not active yet. The Site Manager must grant or update access covering today for immediate entry.',
  'cameraZonePolicy.scheduledContractorPermissionManager':
    'Access for {{contractor}} in this Zone starts in the future and is not active yet. Grant or update access covering today for immediate entry.',
  'cameraZonePolicy.scheduledAssignment':
    'The approved site assignment starts in the future and is not active yet. The contractor representative must request an assignment covering today for immediate entry.',
  'cameraZonePolicy.scheduledIndividual':
    'Individual access for this Zone starts in the future and is not active yet. The contractor representative can grant access starting now for immediate entry.',
  'cameraZonePolicy.openSite': 'Open Site setup',
  'cameraZonePolicy.refresh': 'Refresh access',
  'cameraZonePolicy.refreshing': 'Refreshing…',
  'cameraZonePolicy.missingScope':
    'Site or session context is missing. Sign in and select a Site to view or manage access.',
  'cameraZonePolicy.scopeMismatch':
    'This Zone does not belong to the active Site. Select a Zone in the active Site to manage access.',
  'cameraZonePolicy.nextStepLabel': 'Next step',
  'cameraZonePolicy.firstStepEmpty':
    'Start by selecting a worker below to check prerequisites and who acts next, or manage permissions for this Zone.',
  'cameraZonePolicy.firstStepSelect':
    'Select a worker below to check their current access and next step for this Zone.',
  'cameraZonePolicy.yourAction': 'Your action',
  'cameraZonePolicy.managerAction': 'Site Manager action',
  'cameraZonePolicy.representativeAction': 'Contractor Representative action',
  'cameraZonePolicy.missingZone': 'Zone unavailable in this Site’s access settings.',
  'cameraZonePolicy.finishDrawing': 'Save or discard the region changes to manage access.',
  'cameraZonePolicy.noPpe': 'No items specified for this Zone.',
  'cameraZonePolicy.zonePpe': 'Zone PPE settings',
  'cameraZonePolicy.zonePpeHelp': 'Check the PPE tab for the rules applied to each camera region.',
  'cameraZonePolicy.newTitle': 'Create a new Zone',
  'cameraZonePolicy.workers': 'Worker access',
  'cameraZonePolicy.configured': 'Active permission for this Zone',
  'cameraZonePolicy.list': 'Workers with active permissions',
  'cameraZonePolicy.noRegisteredFace': 'No registered face',
  'cameraZonePolicy.noRegisteredFaceHint':
    'Workers marked "No registered face" still hold configured Zone access, without an active face enrollment on file. Face enrollment alone does not confirm identity or recognition.',
  'cameraZonePolicy.noneGranted': 'No active worker permissions for this Zone.',
  'cameraZonePolicy.grantWorker': 'Grant worker access',
  'cameraZonePolicy.notice': 'PPE rules still apply.',
  'cameraZonePolicy.AWAIT_CONTRACTOR_ZONE':
    'The Site Manager must grant the contractor access to this Zone.',
  'cameraZonePolicy.grantContractorZoneManager':
    'Grant {{contractor}} access to this Zone first. Then check the worker’s site assignment and individual access.',
  'cameraZonePolicy.grantContractorZoneReadyAssignmentManager':
    'Grant {{contractor}} access to this Zone now so the contractor representative can grant individual access.',
  'cameraZonePolicy.unpairedParticipationManager':
    'The approved assignment is under a different participation of {{contractor}}. Grant Zone access on that same contractor participation before individual access can be granted.',
  'cameraZonePolicy.unpairedParticipation':
    'The approved assignment does not share the same contractor participation as this Zone’s contractor access. The Site Manager must grant Zone access on that same contractor participation first.',
  'cameraZonePolicy.faceEnrolledFact': 'Face enrollment is active. It does not grant Zone access.',
  'cameraZonePolicy.serverAccessActiveFact': 'Entry is still verified by the server.',
  'cameraZonePolicy.REQUEST_SITE_ASSIGNMENT':
    'The contractor representative must request a site assignment.',
  'cameraZonePolicy.AWAIT_MANAGER_APPROVAL':
    'Waiting for the Site Manager to approve the assignment.',
  'cameraZonePolicy.reviewAssignmentManager':
    'Approve or reject this site assignment now so the contractor representative can grant individual access.',
  'cameraZonePolicy.GRANT_WORKER_ZONE':
    'The contractor representative can grant individual access.',
  'cameraZonePolicy.WORKER_UNAVAILABLE': 'Worker unavailable',
  'cameraZonePolicy.draft': 'Save the new Zone before assigning workers.',
  'cameraZonePolicy.edit': 'Edit access policy',
  'cameraZonePolicy.create': 'Create Zone',
  'cameraZonePolicy.save': 'Save access policy',
  'cameraZonePolicy.cancel': 'Cancel',
  'cameraZonePolicy.name': 'Zone name',
  'cameraZonePolicy.worker': 'Worker with active Face enrollment',
  'cameraZonePolicy.choose': 'Select a Worker',
  'cameraZonePolicy.clearWorker': 'Clear selection',
  'cameraZonePolicy.targetZoneOnly': 'Target: {{zone}}',
  'cameraZonePolicy.targetZoneWorker': 'Target: {{zone}} · {{worker}}',
  'cameraZonePolicy.targetSiteSetup':
    'Site setup ({{contractor}}) · Zone link: {{zone}} · {{worker}}',
  'cameraZonePolicy.targetSiteSetupGeneric': 'Site setup · Zone link: {{zone}} · {{worker}}',
  'cameraZonePolicy.duplicateWorkerCaution':
    'Multiple workers share this name — verify contractor and ID suffix before granting access.',
  'cameraZonePolicy.selectionCleared':
    'Previous worker selection was cleared after their Face enrollment or site status changed. Select an available worker or open Manage access permissions for this Zone.',
  'cameraZonePolicy.dismissNotice': 'Dismiss notice',
  'cameraZonePolicy.readyActionNote':
    'All access requirements are active for this Zone. Open Manage access permissions to review dates or revoke access.',
  'cameraZonePolicy.none':
    'No active Face enrollments are available at this Site. Face enrollment is separate — you can still manage Zone permissions below.',
  'cameraZonePolicy.grant': 'Manage access permissions',
  'cameraZonePolicy.lockedBadge': 'Locked',
  'cameraZonePolicy.locked':
    'Policy locked (linked to a camera region). Create another Zone to use a different policy.',
  'cameraZonePolicy.saved':
    'Access policy saved. Link a camera region and apply the configuration to AI.',
  'cameraZonePolicy.dialogEnrolledTitle': 'Workers with registered face at this Site ({{count}})',
  'cameraZonePolicy.dialogEnrolledEmpty':
    'No workers have an active face enrollment at this Site yet. Face enrollment does not grant access automatically.',
  'cameraZonePolicy.dialogEnrolledEditHint':
    'Face enrollment does not grant Zone access automatically. Save this policy to review prerequisites and manage permissions below.',
  'cameraZonePolicy.dialogEnrolledHasAccess': 'Active access',
  'cameraZonePolicy.dialogEnrolledNoAccess': 'Not granted',
  'cameraZonePolicy.dialogEnrolledFaceReady': 'Face registered',
};
const vi: Record<keyof typeof en, string> = {
  'cameraZonePolicy.requirements': 'Điều kiện cấp quyền',
  'cameraZonePolicy.contractorPermission': 'Quyền nhà thầu',
  'cameraZonePolicy.assignment': 'Phân công tại công trường',
  'cameraZonePolicy.individual': 'Quyền cá nhân',
  'cameraZonePolicy.available': 'Đã thiết lập',
  'cameraZonePolicy.scheduled': 'Đã lên lịch (chưa hiệu lực)',
  'cameraZonePolicy.missing': 'Chưa có',
  'cameraZonePolicy.assignment.NONE': 'Chưa phân công',
  'cameraZonePolicy.assignment.PENDING': 'Chờ xem xét',
  'cameraZonePolicy.assignment.SAFETY_REVIEWED': 'Chờ duyệt',
  'cameraZonePolicy.assignment.APPROVED': 'Đã duyệt',
  'cameraZonePolicy.setupContractor': 'Thiết lập quyền nhà thầu',
  'cameraZonePolicy.reviewAssignment': 'Xem xét phân công',
  'cameraZonePolicy.requestAssignment': 'Đề nghị phân công',
  'cameraZonePolicy.noAccess': 'Chưa có quyền còn hiệu lực',
  'cameraZonePolicy.expiredWorker':
    'Quyền của công nhân đã hết hạn lúc {{date}}. Liên hệ đại diện nhà thầu để cấp lại quyền cho khu vực này.',
  'cameraZonePolicy.noContractor': 'Chưa gắn nhà thầu. Hãy kiểm tra hồ sơ công nhân trước.',
  'cameraZonePolicy.noParticipation': 'Hãy kiểm tra nhà thầu có tham gia công trường này không.',
  'cameraZonePolicy.noParticipationManager':
    'Thêm nhà thầu của công nhân này trong Thiết lập công trường trước khi cấp quyền khu vực.',
  'cameraZonePolicy.expiredParticipation':
    'Thời hạn tham gia của nhà thầu {{contractor}} tại công trường này đã hết. Hãy gia hạn trước khi cấp quyền.',
  'cameraZonePolicy.scheduledParticipation':
    'Thời hạn tham gia của nhà thầu {{contractor}} tại công trường này bắt đầu trong tương lai và chưa có hiệu lực. Hãy cập nhật thời hạn trong thiết lập công trường nếu cần vào ngay.',
  'cameraZonePolicy.scheduledContractorPermission':
    'Quyền khu vực của nhà thầu bắt đầu trong tương lai và chưa có hiệu lực. Quản lý công trường cần cấp hoặc cập nhật quyền có hiệu lực hôm nay nếu cần vào ngay.',
  'cameraZonePolicy.scheduledContractorPermissionManager':
    'Quyền của nhà thầu {{contractor}} tại khu vực này bắt đầu trong tương lai và chưa có hiệu lực. Hãy cấp hoặc cập nhật quyền có hiệu lực hôm nay nếu cần vào ngay.',
  'cameraZonePolicy.scheduledAssignment':
    'Phân công tại công trường đã duyệt bắt đầu trong tương lai và chưa có hiệu lực. Đại diện nhà thầu cần đề nghị phân công có hiệu lực hôm nay nếu cần vào ngay.',
  'cameraZonePolicy.scheduledIndividual':
    'Quyền cá nhân tại khu vực này bắt đầu trong tương lai và chưa có hiệu lực. Đại diện nhà thầu có thể cấp quyền hiệu lực ngay nếu cần vào ngay.',
  'cameraZonePolicy.openSite': 'Mở thiết lập công trường',
  'cameraZonePolicy.refresh': 'Làm mới quyền',
  'cameraZonePolicy.refreshing': 'Đang làm mới…',
  'cameraZonePolicy.missingScope':
    'Thiếu thông tin công trường hoặc phiên đăng nhập. Hãy đăng nhập và chọn công trường để xem hoặc quản lý quyền.',
  'cameraZonePolicy.scopeMismatch':
    'Khu vực này không thuộc công trường đang chọn. Hãy chọn khu vực thuộc công trường hiện tại để quản lý quyền.',
  'cameraZonePolicy.nextStepLabel': 'Bước tiếp theo',
  'cameraZonePolicy.firstStepEmpty':
    'Chọn một công nhân bên dưới để xem điều kiện còn thiếu và vai trò cần xử lý, hoặc mở quản lý quyền cho khu vực này.',
  'cameraZonePolicy.firstStepSelect':
    'Chọn một công nhân bên dưới để kiểm tra quyền hiện tại và bước tiếp theo tại khu vực này.',
  'cameraZonePolicy.yourAction': 'Bạn có thể thực hiện',
  'cameraZonePolicy.managerAction': 'Cần Quản lý công trường',
  'cameraZonePolicy.representativeAction': 'Cần Đại diện nhà thầu',
  'cameraZonePolicy.missingZone':
    'Không tìm thấy khu vực trong danh sách phân quyền của công trường này.',
  'cameraZonePolicy.finishDrawing': 'Lưu hoặc hủy thay đổi vùng quan sát để quản lý quyền ra vào.',
  'cameraZonePolicy.noPpe': 'Khu vực này chưa quy định trang bị.',
  'cameraZonePolicy.zonePpe': 'PPE của khu vực',
  'cameraZonePolicy.zonePpeHelp':
    'Mở Chính sách PPE để xem quy định áp dụng cho từng vùng trên camera.',
  'cameraZonePolicy.newTitle': 'Tạo khu vực mới',
  'cameraZonePolicy.workers': 'Quyền của công nhân',
  'cameraZonePolicy.configured': 'Đã có quyền tại khu vực này',
  'cameraZonePolicy.list': 'Công nhân đang có quyền',
  'cameraZonePolicy.noRegisteredFace': 'Chưa đăng ký khuôn mặt',
  'cameraZonePolicy.noRegisteredFaceHint':
    'Công nhân gắn nhãn "Chưa đăng ký khuôn mặt" vẫn có quyền khu vực đã cấu hình, nhưng chưa có hồ sơ khuôn mặt đang hoạt động. Đăng ký khuôn mặt không đồng nghĩa đã nhận diện hay xác lập danh tính.',
  'cameraZonePolicy.noneGranted': 'Chưa có công nhân nào có quyền tại khu vực này.',
  'cameraZonePolicy.grantWorker': 'Cấp quyền cho công nhân',
  'cameraZonePolicy.notice': 'Vẫn áp dụng quy định PPE.',
  'cameraZonePolicy.AWAIT_CONTRACTOR_ZONE':
    'Quản lý công trường cần cấp quyền khu vực này cho nhà thầu.',
  'cameraZonePolicy.grantContractorZoneManager':
    'Cấp quyền khu vực này cho nhà thầu {{contractor}} trước. Sau đó kiểm tra phân công và quyền của công nhân.',
  'cameraZonePolicy.grantContractorZoneReadyAssignmentManager':
    'Cấp quyền khu vực này cho nhà thầu {{contractor}} ngay để đại diện nhà thầu có thể cấp quyền cá nhân.',
  'cameraZonePolicy.unpairedParticipationManager':
    'Phân công đã duyệt nằm trên hồ sơ tham gia khác của nhà thầu {{contractor}}. Hãy cấp quyền khu vực trên cùng hồ sơ tham gia của nhà thầu đó trước khi cấp quyền cá nhân.',
  'cameraZonePolicy.unpairedParticipation':
    'Phân công đã duyệt không nằm trên cùng hồ sơ tham gia của nhà thầu đang có quyền tại khu vực này. Quản lý công trường cần cấp quyền khu vực trên cùng hồ sơ tham gia của nhà thầu đó trước.',
  'cameraZonePolicy.faceEnrolledFact':
    'Đã đăng ký khuôn mặt. Việc này không tự cấp quyền vào khu vực.',
  'cameraZonePolicy.serverAccessActiveFact':
    'Hệ thống vẫn kiểm tra quyền khi công nhân vào khu vực.',
  'cameraZonePolicy.REQUEST_SITE_ASSIGNMENT':
    'Đại diện nhà thầu cần gửi đề nghị phân công công nhân vào công trường.',
  'cameraZonePolicy.AWAIT_MANAGER_APPROVAL': 'Đang chờ quản lý công trường duyệt phân công.',
  'cameraZonePolicy.reviewAssignmentManager':
    'Xem xét và duyệt phân công tại công trường này để đại diện nhà thầu có thể cấp quyền cá nhân.',
  'cameraZonePolicy.GRANT_WORKER_ZONE': 'Đại diện nhà thầu có thể cấp quyền cho công nhân này.',
  'cameraZonePolicy.WORKER_UNAVAILABLE': 'Không tìm thấy công nhân',
  'cameraZonePolicy.draft': 'Lưu khu vực mới trước khi cấp quyền cho công nhân.',
  'cameraZonePolicy.edit': 'Sửa chính sách ra vào',
  'cameraZonePolicy.create': 'Tạo khu vực',
  'cameraZonePolicy.save': 'Lưu chính sách ra vào',
  'cameraZonePolicy.cancel': 'Hủy',
  'cameraZonePolicy.name': 'Tên khu vực',
  'cameraZonePolicy.worker': 'Công nhân đã đăng ký khuôn mặt',
  'cameraZonePolicy.choose': 'Chọn công nhân',
  'cameraZonePolicy.clearWorker': 'Bỏ chọn',
  'cameraZonePolicy.targetZoneOnly': 'Đang chọn {{zone}}',
  'cameraZonePolicy.targetZoneWorker': 'Đang chọn {{worker}} · {{zone}}',
  'cameraZonePolicy.targetSiteSetup':
    'Thiết lập công trường ({{contractor}}) · Quyền khu vực: {{zone}} · {{worker}}',
  'cameraZonePolicy.targetSiteSetupGeneric':
    'Thiết lập công trường · Quyền khu vực: {{zone}} · {{worker}}',
  'cameraZonePolicy.duplicateWorkerCaution':
    'Có nhiều công nhân trùng tên. Hãy đối chiếu nhà thầu và các ký tự cuối của mã công nhân trước khi cấp quyền.',
  'cameraZonePolicy.selectionCleared':
    'Đã bỏ lựa chọn công nhân trước đó do trạng thái đăng ký khuôn mặt hoặc công trường thay đổi. Hãy chọn công nhân khả dụng hoặc mở Quản lý quyền ra vào của khu vực.',
  'cameraZonePolicy.dismissNotice': 'Đóng thông báo',
  'cameraZonePolicy.readyActionNote':
    'Các điều kiện quyền tại khu vực này đang có hiệu lực. Mở Quản lý quyền ra vào để xem thời hạn hoặc thu hồi quyền.',
  'cameraZonePolicy.none':
    'Chưa có công nhân có mẫu khuôn mặt đang hoạt động tại công trường này. Đăng ký khuôn mặt là bước riêng — bạn vẫn có thể quản lý quyền khu vực bên dưới.',
  'cameraZonePolicy.grant': 'Quản lý quyền ra vào',
  'cameraZonePolicy.lockedBadge': 'Đã khóa',
  'cameraZonePolicy.locked':
    'Chính sách đã khóa do đã gắn vùng camera. Tạo khu vực khác nếu cần đổi chính sách.',
  'cameraZonePolicy.saved':
    'Đã lưu chính sách ra vào. Liên kết vùng camera và áp dụng cấu hình cho AI.',
  'cameraZonePolicy.dialogEnrolledTitle':
    'Công nhân đã đăng ký khuôn mặt tại công trường ({{count}})',
  'cameraZonePolicy.dialogEnrolledEmpty':
    'Chưa có công nhân nào đăng ký khuôn mặt tại công trường này. Đăng ký khuôn mặt không tự cấp quyền ra vào.',
  'cameraZonePolicy.dialogEnrolledEditHint':
    'Đăng ký khuôn mặt không tự cấp quyền ra vào. Lưu chính sách này để kiểm tra điều kiện và cấp quyền chi tiết ngay bên dưới.',
  'cameraZonePolicy.dialogEnrolledHasAccess': 'Đang có quyền',
  'cameraZonePolicy.dialogEnrolledNoAccess': 'Chưa cấp quyền',
  'cameraZonePolicy.dialogEnrolledFaceReady': 'Đã đăng ký mặt',
};
registerFeatureCatalog({ en, vi });

const GENERATED_TECHNICAL_ID_RE =
  /^(?:(?:ZONE|CAM|CAMERA)[-_])?(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;

function isGeneratedTechnicalId(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && GENERATED_TECHNICAL_ID_RE.test(trimmed);
}

function readHttpErrorStatus(error: unknown): number | undefined {
  if (error instanceof ApiError) return error.status;
  if (error && typeof error === 'object' && 'status' in error && typeof error.status === 'number') {
    return error.status;
  }
  return undefined;
}

function PolicyNavLink({
  to,
  className,
  children,
  'data-action-priority': dataActionPriority,
  'aria-describedby': ariaDescribedBy,
}: {
  to: string;
  className: string;
  children: ReactNode;
  'data-action-priority'?: string;
  'aria-describedby'?: string;
}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <Link
        to={to}
        data-action-priority={dataActionPriority}
        aria-describedby={ariaDescribedBy}
        className={className}
      >
        {children}
      </Link>
    );
  }
  return (
    <a
      href={to}
      data-action-priority={dataActionPriority}
      aria-describedby={ariaDescribedBy}
      className={className}
    >
      {children}
    </a>
  );
}

export function CameraZonePolicyPanel({
  client,
  token,
  siteId,
  cameraId,
  credentialNonce,
  zone,
  disabled,
  onSaved,
  onDraftStateChange,
  onUnauthorized,
}: {
  client: SmartSiteManagementClient;
  token: string;
  siteId: string;
  cameraId?: string;
  credentialNonce: number;
  zone: ZoneResponse | null;
  disabled: boolean;
  onSaved: (zone: ZoneResponse) => void;
  onDraftStateChange?: (state: { dirty: boolean; saving: boolean }) => void;
  onUnauthorized?: () => void;
}) {
  const { t, i18n } = useTranslation(SAFETY_NAMESPACE);
  const cache = useQueryClient();
  const grantedListId = useId();
  const targetId = useId();
  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const [name, setName] = useState('');
  const [policy, setPolicy] = useState<ZoneResponse['restrictionPolicy']>('NONE');
  const [workerChoice, setWorkerChoice] = useState<{ scope: string; id: string } | null>(null);
  const [clearedNoticeScope, setClearedNoticeScope] = useState<string | null>(null);
  const workerScope = JSON.stringify([siteId, zone?.id, credentialNonce]);
  const workerId = workerChoice?.scope === workerScope ? workerChoice.id : '';
  const hasScope = Boolean(siteId.trim() && token.trim());
  const hasZoneId = Boolean(zone?.id.trim());
  const zoneMatchesSite = Boolean(zone && hasZoneId && hasScope && zone.siteId === siteId);
  const hasZoneSiteMismatch = Boolean(zone && hasZoneId && hasScope && zone.siteId !== siteId);
  const requiresPermission =
    !mode && zoneMatchesSite && zone?.restrictionPolicy === 'AUTHORIZATION_REQUIRED';
  const dialogPreviewsWorkers = Boolean(
    mode !== null &&
    policy === 'AUTHORIZATION_REQUIRED' &&
    hasScope &&
    (mode === 'create' || zoneMatchesSite),
  );
  const showMissingScopeForAuthZone =
    !mode && !disabled && !hasScope && zone?.restrictionPolicy === 'AUTHORIZATION_REQUIRED';
  const setup = useQuery({
    queryKey: ['camera-zone-workers', siteId, credentialNonce],
    queryFn: () => client.accessSetup(token, siteId),
    enabled: (requiresPermission || dialogPreviewsWorkers) && !disabled && hasScope,
    retry: false,
    gcTime: 0,
  });
  const setupErrorStatus = readHttpErrorStatus(setup.error);
  const isAccessDenied = setup.isError && (setupErrorStatus === 401 || setupErrorStatus === 403);
  const lastUnauthorizedErrorRef = useRef<unknown>(null);
  useEffect(() => {
    if (
      setup.isError &&
      setupErrorStatus === 401 &&
      lastUnauthorizedErrorRef.current !== setup.error
    ) {
      lastUnauthorizedErrorRef.current = setup.error;
      onUnauthorized?.();
    } else if (!setup.isError) {
      lastUnauthorizedErrorRef.current = null;
    }
  }, [setup.isError, setup.error, setupErrorStatus, onUnauthorized]);
  const workerLabel = createWorkerLabel(setup.data);
  const enrolled = setup.isError
    ? []
    : (setup.data?.workers.filter((w) => w.faceRegistered === true) ?? []);
  const selected = requiresPermission && enrolled.find((w) => w.id === workerId);
  // A transient outage may recover with the same worker. A confirmed removal
  // or loss of authority must not silently restore a grant target later.
  const scopeOrZoneInvalid =
    !zoneMatchesSite ||
    isAccessDenied ||
    (setup.isSuccess && !setup.data.zones.some((z) => z.id === zone?.id));
  if (workerChoice) {
    if (workerScope !== workerChoice.scope || scopeOrZoneInvalid) {
      setWorkerChoice(null);
      if (clearedNoticeScope !== null) setClearedNoticeScope(null);
    } else if (setup.isSuccess && !enrolled.some((w) => w.id === workerId)) {
      setWorkerChoice(null);
      setClearedNoticeScope(workerScope);
    }
  } else if (
    clearedNoticeScope &&
    (clearedNoticeScope !== workerScope ||
      zone?.restrictionPolicy !== 'AUTHORIZATION_REQUIRED' ||
      scopeOrZoneInvalid)
  ) {
    setClearedNoticeScope(null);
  }
  const scoped =
    setup.data &&
    zone &&
    (requiresPermission || (mode === 'edit' && policy === 'AUTHORIZATION_REQUIRED')) &&
    !setup.isError &&
    !disabled &&
    setup.data.zones.some((z) => z.id === zone.id)
      ? scopeAccessSetupToZone(setup.data, zone.id)
      : null;
  const now = new Date();
  const nowMs = now.getTime();
  // Recompute the local display at a known boundary even if the query never
  // changes. The Backend still evaluates actual entry at the event timestamp.
  const [, refreshWindow] = useReducer((value: number) => value + 1, 0);
  let nextBoundary = Infinity;
  if (scoped) {
    for (const records of [
      scoped.participations,
      scoped.assignments,
      scoped.contractorPermissions,
      scoped.workerPermissions,
    ]) {
      for (const record of records) {
        for (const iso of [
          record.validFrom,
          record.validUntil,
          'revokedAt' in record ? record.revokedAt : null,
        ]) {
          if (typeof iso !== 'string') continue;
          const deadline = Date.parse(iso);
          if (deadline > nowMs) nextBoundary = Math.min(nextBoundary, deadline);
        }
      }
    }
  }
  useEffect(() => {
    if (!Number.isFinite(nextBoundary)) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = nextBoundary - Date.now();
      if (remaining <= 0) refreshWindow();
      else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [nextBoundary]);
  const readiness =
    scoped && selected ? evaluateWorkerZoneAccessReadiness(scoped, selected.id, now) : null;
  const contractorParticipations =
    selected && selected.contractorId !== null
      ? (scoped?.participations.filter((p) => p.contractorId === selected.contractorId) ?? [])
      : [];
  const actionableParticipations = contractorParticipations.filter((p) =>
    isActionableParticipation(p, nowMs),
  );
  const activeParticipations = actionableParticipations.filter((p) =>
    isActiveParticipation(p, nowMs),
  );
  const activeParticipationById = new Map(activeParticipations.map((p) => [p.id, p]));
  const contractor = activeParticipations[0];
  const futureContractor = !contractor
    ? actionableParticipations.find((p) => !isActiveParticipation(p, nowMs))
    : undefined;
  const expiredContractor =
    !contractor && !futureContractor
      ? contractorParticipations.find((p) => isExpiredParticipation(p, nowMs))
      : undefined;
  const activeContractorPermsNow =
    selected && scoped
      ? scoped.contractorPermissions.filter((cp) => {
          const parent = activeParticipationById.get(cp.siteContractorId);
          return Boolean(
            parent &&
            isWindowActive(cp.validFrom, cp.validUntil, cp.revokedAt, nowMs) &&
            isContained(cp.validFrom, cp.validUntil, parent.validFrom, parent.validUntil),
          );
        })
      : [];
  const hasActiveContractorPerm = activeContractorPermsNow.length > 0;
  const hasFutureContractorPerm = Boolean(
    !hasActiveContractorPerm && readiness && readiness.activeContractorPermissionCount > 0,
  );
  const activeApprovedAssignmentsNow =
    selected && scoped
      ? scoped.assignments.filter((a) => {
          if (
            a.workerId !== selected.id ||
            a.status !== 'APPROVED' ||
            !a.siteContractorId ||
            !a.validUntil
          ) {
            return false;
          }
          const parent = activeParticipationById.get(a.siteContractorId);
          return Boolean(
            parent &&
            isWindowActive(a.validFrom, a.validUntil, null, nowMs) &&
            isContained(a.validFrom, a.validUntil, parent.validFrom, parent.validUntil),
          );
        })
      : [];
  const hasActiveApprovedAssignment = activeApprovedAssignmentsNow.length > 0;
  const activeContractorPermParticipationIds = new Set(
    activeContractorPermsNow.map((cp) => cp.siteContractorId),
  );
  const hasPairedActiveAssignment = activeApprovedAssignmentsNow.some(
    (a) =>
      a.siteContractorId !== null && activeContractorPermParticipationIds.has(a.siteContractorId),
  );
  const hasUnpairedActiveAssignment = Boolean(
    hasActiveContractorPerm && hasActiveApprovedAssignment && !hasPairedActiveAssignment,
  );
  const unpairedParticipation = hasUnpairedActiveAssignment
    ? activeApprovedAssignmentsNow
        .map((a) =>
          a.siteContractorId ? activeParticipationById.get(a.siteContractorId) : undefined,
        )
        .find(Boolean)
    : undefined;
  const contractorStepActive = hasActiveContractorPerm && !hasUnpairedActiveAssignment;
  const selectedAssignments = new Set(
    scoped?.assignments
      .filter((a) => selected && a.workerId === selected.id && a.status === 'APPROVED')
      .map((a) => a.id),
  );
  const hasFutureApprovedAssignment = Boolean(
    !hasActiveApprovedAssignment && readiness?.assignmentState === 'APPROVED',
  );
  const hasFutureIndividual = Boolean(
    selected &&
    scoped &&
    readiness &&
    !readiness.hasActiveConfiguredPermission &&
    scoped.workerPermissions.some((wp) => {
      if (!selectedAssignments.has(wp.workerAssignmentId)) return false;
      const start = Date.parse(wp.validFrom);
      if (!Number.isFinite(start) || start <= nowMs) return false;
      // Check the complete assignment and contractor chain at the start instant.
      return evaluateWorkerZoneAccessReadiness(
        { ...scoped, workerPermissions: [wp] },
        selected.id,
        new Date(start),
      ).hasActiveConfiguredPermission;
    }),
  );
  // Use the same scoped chain as the access check, immediately before expiry.
  // A revoked grant or another Zone must not be described as renewable here.
  const expiredAt =
    selected &&
    scoped &&
    readiness &&
    !readiness.hasActiveConfiguredPermission &&
    !hasFutureIndividual
      ? scoped.workerPermissions.reduce((latest, wp) => {
          if (wp.revokedAt !== null || !selectedAssignments.has(wp.workerAssignmentId))
            return latest;
          const end = Date.parse(wp.validUntil);
          if (!Number.isFinite(end) || end > nowMs || end <= latest) return latest;
          const wasActive = evaluateWorkerZoneAccessReadiness(
            { ...scoped, workerPermissions: [wp] },
            selected.id,
            new Date(end - 1),
          ).hasActiveConfiguredPermission;
          return wasActive ? end : latest;
        }, 0)
      : 0;
  const granted =
    scoped?.workers.filter(
      (w) => evaluateWorkerZoneAccessReadiness(scoped, w.id, now).hasActiveConfiguredPermission,
    ) ?? [];
  const hasUnregisteredGranted = granted.some((w) => w.faceRegistered !== true);
  const href = new URLSearchParams({ siteId, zoneId: zone?.id ?? '' });
  if (selected) href.set('workerId', selected.id);
  const safeCameraId = sanitizeSafetyQueryId(cameraId);
  if (safeCameraId) href.set('cameraId', safeCameraId);
  const needsSiteSetup = Boolean(selected && selected.contractorId !== null && !contractor);
  function nextGrantStep() {
    if (!selected || !readiness || !scoped || readiness.hasActiveConfiguredPermission) return null;
    if (selected.contractorId === null)
      return {
        step: null,
        owner: null,
        action: null,
        message: t('cameraZonePolicy.noContractor'),
      } as const;
    const manager = scoped.canGrantContractorZones ? 'yourAction' : 'managerAction';
    const representative = scoped.canGrantWorkerZones ? 'yourAction' : 'representativeAction';
    if (needsSiteSetup) {
      const message = futureContractor
        ? t('cameraZonePolicy.scheduledParticipation', { contractor: futureContractor.name })
        : expiredContractor
          ? t('cameraZonePolicy.expiredParticipation', { contractor: expiredContractor.name })
          : t(
              scoped.canGrantContractorZones
                ? 'cameraZonePolicy.noParticipationManager'
                : 'cameraZonePolicy.noParticipation',
            );
      return { step: 'contractorPermission', owner: manager, action: null, message } as const;
    }
    if (!hasActiveContractorPerm) {
      const message =
        scoped.canGrantContractorZones && contractor
          ? t(
              hasFutureContractorPerm
                ? 'cameraZonePolicy.scheduledContractorPermissionManager'
                : hasActiveApprovedAssignment
                  ? 'cameraZonePolicy.grantContractorZoneReadyAssignmentManager'
                  : 'cameraZonePolicy.grantContractorZoneManager',
              { contractor: contractor.name },
            )
          : t(
              hasFutureContractorPerm
                ? 'cameraZonePolicy.scheduledContractorPermission'
                : 'cameraZonePolicy.AWAIT_CONTRACTOR_ZONE',
            );
      return {
        step: 'contractorPermission',
        owner: manager,
        action: 'setupContractor',
        message,
      } as const;
    }
    if (!hasActiveApprovedAssignment) {
      if (
        readiness.assignmentState === 'PENDING' ||
        readiness.assignmentState === 'SAFETY_REVIEWED'
      ) {
        return {
          step: 'assignment',
          owner: scoped.canReviewAssignments ? 'yourAction' : 'managerAction',
          action: 'reviewAssignment',
          message: t(
            scoped.canReviewAssignments
              ? 'cameraZonePolicy.reviewAssignmentManager'
              : 'cameraZonePolicy.AWAIT_MANAGER_APPROVAL',
          ),
        } as const;
      }
      return {
        step: 'assignment',
        owner: representative,
        action: 'requestAssignment',
        message: t(
          hasFutureApprovedAssignment
            ? 'cameraZonePolicy.scheduledAssignment'
            : 'cameraZonePolicy.REQUEST_SITE_ASSIGNMENT',
        ),
      } as const;
    }
    if (hasUnpairedActiveAssignment) {
      const targetContractor = unpairedParticipation ?? contractor;
      return {
        step: 'contractorPermission',
        owner: manager,
        action: 'setupContractor',
        message:
          scoped.canGrantContractorZones && targetContractor
            ? t('cameraZonePolicy.unpairedParticipationManager', {
                contractor: targetContractor.name,
              })
            : t('cameraZonePolicy.unpairedParticipation'),
      } as const;
    }
    return {
      step: 'individual',
      owner: representative,
      action: 'grantWorker',
      message: t(
        hasFutureIndividual
          ? 'cameraZonePolicy.scheduledIndividual'
          : 'cameraZonePolicy.GRANT_WORKER_ZONE',
      ),
    } as const;
  }
  const next = nextGrantStep();
  const activeStep = next?.step;
  const nextActionOwner = next?.owner;
  const canActOnZonePermissions = next?.owner === 'yourAction' && next.action !== null;
  const accessLabel = canActOnZonePermissions ? next.action : 'grant';
  const save = useMutation({
    mutationFn: () => {
      if (mode === 'edit') {
        if (!zone || zone.siteId !== siteId || zone.configurationLocked)
          throw new Error(t('cameraZonePolicy.locked'));
        return client.updateZonePolicy(token, siteId, zone.id, {
          type: zone.type,
          restrictionPolicy: policy,
          requiredPpe: zone.requiredPpe,
        });
      }
      return client.createZone(token, siteId, {
        name: name.trim(),
        type: policy === 'NONE' ? 'STANDARD' : 'RESTRICTED',
        restrictionPolicy: policy,
        requiredPpe: [],
      });
    },
    onSuccess: async (saved) => {
      if (saved.siteId !== siteId) throw new Error('Zone response scope mismatch');
      await cache.invalidateQueries({ predicate: (q) => q.queryKey.includes(siteId) });
      setMode(null);
      onSaved(saved);
    },
  });
  const hasZonePolicyDraft =
    mode === 'create'
      ? name.trim().length > 0 || policy !== 'NONE'
      : mode === 'edit' && zone !== null
        ? policy !== zone.restrictionPolicy
        : false;
  useLayoutEffect(() => {
    onDraftStateChange?.({ dirty: hasZonePolicyDraft, saving: save.isPending });
  }, [hasZonePolicyDraft, save.isPending, onDraftStateChange]);
  useLayoutEffect(() => {
    return () => {
      onDraftStateChange?.({ dirty: false, saving: false });
    };
  }, [onDraftStateChange]);
  const busy = disabled || save.isPending;
  const canSave =
    !busy &&
    hasScope &&
    (mode === 'create'
      ? name.trim().length > 0
      : mode === 'edit' &&
        zoneMatchesSite &&
        zone !== null &&
        !zone.configurationLocked &&
        policy !== zone.restrictionPolicy);
  const buttonClass =
    'inline-flex min-h-11 sm:min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900';
  const primaryActionClass =
    'inline-flex min-h-11 sm:min-h-9 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900';
  const secondaryActionClass =
    'inline-flex min-h-11 sm:min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900';
  const canOpenSiteSetup = Boolean(needsSiteSetup && scoped?.canGrantContractorZones && hasScope);
  const rawZoneCode = zone?.code.trim() ?? '';
  const zoneCode = isGeneratedTechnicalId(rawZoneCode) ? '' : rawZoneCode;
  const zoneScopeLabel = zone ? (zoneCode ? `${zone.name} (${zoneCode})` : zone.name) : '';
  const selectedLabel = selected ? workerLabel(selected) : '';
  const isDuplicateSelectedWorker = Boolean(selected && selectedLabel !== selected.name);
  const showClearedNotice = Boolean(
    clearedNoticeScope === workerScope && !selected && scoped && !setup.isError,
  );
  const siteSetupContractorName = futureContractor?.name ?? expiredContractor?.name ?? '';
  const actionTargetText = !zone
    ? ''
    : !selected
      ? t('cameraZonePolicy.targetZoneOnly', { zone: zoneScopeLabel })
      : canOpenSiteSetup
        ? siteSetupContractorName
          ? t('cameraZonePolicy.targetSiteSetup', {
              contractor: siteSetupContractorName,
              zone: zoneScopeLabel,
              worker: selectedLabel,
            })
          : t('cameraZonePolicy.targetSiteSetupGeneric', {
              zone: zoneScopeLabel,
              worker: selectedLabel,
            })
        : t('cameraZonePolicy.targetZoneWorker', {
            zone: zoneScopeLabel,
            worker: selectedLabel,
          });
  const picker = requiresPermission && !disabled && (
    <div
      aria-busy={setup.isFetching ? 'true' : 'false'}
      className="space-y-3.5 border-t border-slate-200/80 px-4 py-3.5 text-[13px] text-slate-700 sm:px-5 sm:py-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconUsers className="h-4 w-4 shrink-0 text-slate-500" />
          <h5 className="text-sm font-semibold text-slate-950">{t('cameraZonePolicy.workers')}</h5>
        </div>
        {scoped && (
          <button
            type="button"
            className="-ml-2 inline-flex min-h-11 sm:ml-0 sm:min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            disabled={busy || setup.isFetching}
            onClick={() => void setup.refetch()}
          >
            <IconRefresh
              className={`h-3.5 w-3.5 shrink-0 ${setup.isFetching ? 'animate-spin' : ''}`}
            />
            <span>
              {t(setup.isFetching ? 'cameraZonePolicy.refreshing' : 'cameraZonePolicy.refresh')}
            </span>
          </button>
        )}
      </div>
      {setup.isPending ? (
        <p role="status" className="text-[13px] text-slate-500">
          {tr('site_access_setup_view.loading_site_access_setup')}
        </p>
      ) : setup.isError || !scoped ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg bg-rose-50/80 px-3 py-2.5 text-[13px] text-rose-950 ring-1 ring-inset ring-rose-200/80"
        >
          <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
          <span className="min-w-0 flex-1">
            {setup.isError ? userErrorMessage(setup.error) : t('cameraZonePolicy.missingZone')}
          </span>
          {!isAccessDenied && (
            <button
              className={buttonClass}
              type="button"
              disabled={setup.isFetching}
              onClick={() => void setup.refetch()}
            >
              {setup.isFetching ? t('cameraZonePolicy.refreshing') : tr('common.retry')}
            </button>
          )}
        </div>
      ) : (
        <>
          {showClearedNotice && (
            <div
              role="status"
              data-testid="camera-zone-selection-cleared"
              className="flex items-start justify-between gap-2.5 rounded-lg bg-amber-50/80 px-3.5 py-2.5 text-[13px] leading-relaxed text-amber-950 ring-1 ring-inset ring-amber-200/80"
            >
              <div className="flex min-w-0 items-start gap-2">
                <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <p className="min-w-0 [overflow-wrap:anywhere]">
                  {t('cameraZonePolicy.selectionCleared')}
                </p>
              </div>
              <button
                type="button"
                aria-label={t('cameraZonePolicy.dismissNotice')}
                className="-mr-1 -mt-1 inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-amber-800 transition-colors hover:bg-amber-100 hover:text-amber-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 sm:min-h-8 sm:min-w-8"
                onClick={() => setClearedNoticeScope(null)}
              >
                <IconX className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {!enrolled.length ? (
            <div className="space-y-2.5">
              <p
                role={showClearedNotice ? undefined : 'status'}
                className="text-[13px] text-slate-600"
              >
                {t('cameraZonePolicy.none')}
              </p>
              <p
                id={targetId}
                data-testid="camera-zone-action-target"
                className="text-xs text-slate-500 [overflow-wrap:anywhere]"
              >
                {actionTargetText}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <PolicyNavLink
                  data-action-priority="primary"
                  aria-describedby={targetId}
                  className={`${primaryActionClass} w-full sm:w-auto`}
                  to={`/zone-permissions?${href}`}
                >
                  <span>{t('cameraZonePolicy.grant')}</span>
                </PolicyNavLink>
                <span className="text-xs text-slate-500">{t('cameraZonePolicy.notice')}</span>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {!selected && !showClearedNotice && (
                <p
                  data-testid="camera-zone-first-step"
                  className="text-[13px] leading-relaxed text-slate-600"
                >
                  {t(
                    granted.length === 0
                      ? 'cameraZonePolicy.firstStepEmpty'
                      : 'cameraZonePolicy.firstStepSelect',
                  )}
                </p>
              )}
              <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <label className="block min-w-0 text-xs font-medium text-slate-700">
                  {t('cameraZonePolicy.worker')}
                  <SmartNativeSelect
                    className="mt-1 block w-full min-h-11 sm:min-h-9 h-auto rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] font-medium text-slate-900 hover:border-slate-300"
                    value={selected ? selected.id : ''}
                    disabled={busy}
                    onChange={(e) => {
                      setClearedNoticeScope(null);
                      setWorkerChoice(
                        e.target.value ? { scope: workerScope, id: e.target.value } : null,
                      );
                    }}
                  >
                    <option value="">{t('cameraZonePolicy.choose')}</option>
                    {enrolled.map((w) => (
                      <option key={w.id} value={w.id}>
                        {workerLabel(w)}
                      </option>
                    ))}
                  </SmartNativeSelect>
                </label>
                {!selected ? (
                  <PolicyNavLink
                    data-action-priority="primary"
                    aria-describedby={targetId}
                    className={`${primaryActionClass} w-full sm:w-auto`}
                    to={`/zone-permissions?${href}`}
                  >
                    <span>{t('cameraZonePolicy.grant')}</span>
                  </PolicyNavLink>
                ) : (
                  <button
                    type="button"
                    data-testid="camera-zone-clear-worker"
                    className={`${secondaryActionClass} justify-self-start sm:justify-self-auto`}
                    disabled={busy}
                    onClick={() => {
                      setClearedNoticeScope(null);
                      setWorkerChoice(null);
                    }}
                  >
                    <IconX className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    <span>{t('cameraZonePolicy.clearWorker')}</span>
                  </button>
                )}
              </div>
              {!selected && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <p
                    id={targetId}
                    data-testid="camera-zone-action-target"
                    className="[overflow-wrap:anywhere]"
                  >
                    {actionTargetText}
                  </p>
                  <p>{t('cameraZonePolicy.notice')}</p>
                </div>
              )}
            </div>
          )}
          {readiness && selected && (
            <div role="status" className="space-y-3 border-t border-slate-200/80 pt-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div className="flex min-w-0 items-start gap-2">
                  <IconUser className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                  <strong className="min-w-0 text-sm font-semibold leading-snug text-slate-950 [overflow-wrap:anywhere]">
                    {selectedLabel} · {zone.name}
                    {contractor && !isDuplicateSelectedWorker && <> · {contractor.name}</>}
                  </strong>
                </div>
                <span
                  className={
                    readiness.hasActiveConfiguredPermission
                      ? 'inline-flex items-center gap-1.5 pl-6 text-xs font-semibold text-emerald-700 sm:pl-0'
                      : 'inline-flex items-center gap-1.5 pl-6 text-xs font-medium text-slate-600 sm:pl-0'
                  }
                >
                  {readiness.hasActiveConfiguredPermission ? (
                    <IconCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                    />
                  )}
                  {readiness.hasActiveConfiguredPermission
                    ? t('cameraZonePolicy.configured')
                    : t('cameraZonePolicy.noAccess')}
                </span>
              </div>
              <div
                data-testid="camera-zone-worker-status-facts"
                className="space-y-0.5 text-xs leading-relaxed text-slate-600"
              >
                <p>{t('cameraZonePolicy.faceEnrolledFact')}</p>
                {expiredAt > 0 && (
                  <p className="font-semibold text-amber-800">
                    {t('cameraZonePolicy.expiredWorker', {
                      date: new Intl.DateTimeFormat(i18n.language, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }).format(expiredAt),
                    })}
                  </p>
                )}
                {readiness.hasActiveConfiguredPermission && (
                  <p>{t('cameraZonePolicy.serverAccessActiveFact')}</p>
                )}
              </div>
              {isDuplicateSelectedWorker && (
                <p
                  data-testid="camera-zone-duplicate-worker-notice"
                  className="flex items-start gap-2 rounded-lg bg-amber-50/80 px-3.5 py-2.5 text-[13px] leading-relaxed text-amber-950 ring-1 ring-inset ring-amber-200/80"
                >
                  <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <span className="min-w-0">{t('cameraZonePolicy.duplicateWorkerCaution')}</span>
                </p>
              )}
              {next && (
                <div
                  data-testid="camera-zone-next-action"
                  className="flex flex-col gap-2.5 rounded-lg bg-slate-50/90 px-3.5 py-3 ring-1 ring-inset ring-slate-200/90 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                      <strong className="font-semibold text-slate-900">
                        {t('cameraZonePolicy.nextStepLabel')}
                      </strong>
                      {nextActionOwner && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">
                            /
                          </span>
                          <span
                            className={
                              nextActionOwner === 'yourAction'
                                ? 'font-medium text-sky-700'
                                : 'font-medium text-slate-500'
                            }
                          >
                            {t(`cameraZonePolicy.${nextActionOwner}`)}
                          </span>
                        </>
                      )}
                    </div>
                    <p className="text-[13px] leading-relaxed text-slate-700">{next.message}</p>
                    <p
                      id={targetId}
                      data-testid="camera-zone-action-target"
                      className="text-xs leading-relaxed text-slate-500 [overflow-wrap:anywhere]"
                    >
                      {actionTargetText}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col gap-1.5 sm:items-end">
                    <div className="flex flex-wrap items-center gap-2">
                      {canOpenSiteSetup ? (
                        <>
                          <PolicyNavLink
                            data-action-priority="primary"
                            aria-describedby={targetId}
                            className={`${primaryActionClass} w-full sm:w-auto`}
                            to={`/site-setup?siteId=${encodeURIComponent(siteId)}`}
                          >
                            <span>{t('cameraZonePolicy.openSite')}</span>
                          </PolicyNavLink>
                          <PolicyNavLink
                            data-action-priority="secondary"
                            aria-describedby={targetId}
                            className={`${secondaryActionClass} w-full sm:w-auto`}
                            to={`/zone-permissions?${href}`}
                          >
                            {t('cameraZonePolicy.grant')}
                          </PolicyNavLink>
                        </>
                      ) : (
                        <PolicyNavLink
                          data-action-priority={canActOnZonePermissions ? 'primary' : 'secondary'}
                          aria-describedby={targetId}
                          className={`${
                            canActOnZonePermissions ? primaryActionClass : secondaryActionClass
                          } w-full sm:w-auto`}
                          to={`/zone-permissions?${href}`}
                        >
                          <span>{t(`cameraZonePolicy.${accessLabel}`)}</span>
                        </PolicyNavLink>
                      )}
                    </div>
                    <span className="text-xs text-slate-500">{t('cameraZonePolicy.notice')}</span>
                  </div>
                </div>
              )}
              <ul
                aria-label={t('cameraZonePolicy.requirements')}
                className="divide-y divide-slate-200/70 border-y border-slate-200/80"
              >
                {(
                  [
                    [
                      'contractorPermission',
                      contractorStepActive
                        ? 'available'
                        : hasFutureContractorPerm
                          ? 'scheduled'
                          : 'missing',
                      contractorStepActive,
                    ],
                    [
                      'assignment',
                      hasActiveApprovedAssignment
                        ? 'assignment.APPROVED'
                        : hasFutureApprovedAssignment
                          ? 'scheduled'
                          : `assignment.${readiness.assignmentState}`,
                      hasActiveApprovedAssignment,
                    ],
                    [
                      'individual',
                      readiness.hasActiveConfiguredPermission
                        ? 'available'
                        : hasFutureIndividual
                          ? 'scheduled'
                          : 'missing',
                      readiness.hasActiveConfiguredPermission,
                    ],
                  ] as const
                ).map(([label, state, done], index) => {
                  const isNext = label === activeStep;
                  const isScheduled =
                    state === 'scheduled' ||
                    state === 'assignment.PENDING' ||
                    state === 'assignment.SAFETY_REVIEWED';
                  return (
                    <li
                      key={label}
                      aria-current={isNext ? 'step' : undefined}
                      className={
                        isNext
                          ? 'flex items-center justify-between gap-3 bg-slate-50/90 px-3.5 py-2.5 text-[13px]'
                          : 'flex items-center justify-between gap-3 px-3.5 py-2.5 text-[13px]'
                      }
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        {done ? (
                          <span
                            aria-hidden="true"
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"
                          >
                            <IconCheck className="h-3 w-3" />
                          </span>
                        ) : isScheduled ? (
                          <IconClock className="h-4 w-4 shrink-0 text-amber-600" />
                        ) : isNext ? (
                          <span
                            aria-hidden="true"
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 border-slate-900 bg-white"
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-slate-900" />
                          </span>
                        ) : (
                          <span
                            aria-hidden="true"
                            className="inline-flex h-4 w-4 shrink-0 rounded-full border-[1.5px] border-dashed border-slate-300"
                          />
                        )}
                        <span
                          className={
                            isNext
                              ? 'min-w-0 font-semibold leading-snug text-slate-950'
                              : done
                                ? 'min-w-0 font-medium leading-snug text-slate-800'
                                : 'min-w-0 leading-snug text-slate-500'
                          }
                        >
                          {index + 1}. {t(`cameraZonePolicy.${label}`)}
                        </span>
                        {isNext && (
                          <span className="sr-only"> ({t('cameraZonePolicy.nextStepLabel')})</span>
                        )}
                      </div>
                      <span
                        className={
                          done
                            ? 'shrink-0 text-right text-xs font-medium text-emerald-700'
                            : isScheduled
                              ? 'shrink-0 rounded bg-amber-50 px-1.5 py-0.5 text-right text-xs font-medium text-amber-900'
                              : isNext
                                ? 'shrink-0 text-right text-xs font-semibold text-slate-900'
                                : 'shrink-0 text-right text-xs text-slate-500'
                        }
                      >
                        {t(`cameraZonePolicy.${state}`)}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {!next && (
                <div className="flex flex-col gap-2.5 rounded-lg bg-emerald-50/50 px-3.5 py-3 ring-1 ring-inset ring-emerald-200/80 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-0.5">
                    <p
                      data-testid="camera-zone-ready-summary"
                      className="text-[13px] leading-relaxed text-emerald-950"
                    >
                      {t('cameraZonePolicy.readyActionNote')}
                    </p>
                    <p
                      id={targetId}
                      data-testid="camera-zone-action-target"
                      className="text-xs leading-relaxed text-emerald-800/90 [overflow-wrap:anywhere]"
                    >
                      {actionTargetText}
                    </p>
                    <span className="block text-xs text-emerald-800">
                      {t('cameraZonePolicy.notice')}
                    </span>
                  </div>
                  <PolicyNavLink
                    data-action-priority="secondary"
                    aria-describedby={targetId}
                    className={`${secondaryActionClass} w-full shrink-0 sm:w-auto`}
                    to={`/zone-permissions?${href}`}
                  >
                    {t('cameraZonePolicy.grant')}
                  </PolicyNavLink>
                </div>
              )}
            </div>
          )}
          <div className="border-t border-slate-200/80 pt-3">
            <h5 id={grantedListId} className="text-xs font-semibold text-slate-700">
              {t('cameraZonePolicy.list')} ({granted.length})
            </h5>
            {granted.length ? (
              <>
                <ul
                  aria-labelledby={grantedListId}
                  className="mt-1.5 max-h-40 divide-y divide-slate-100 overflow-auto"
                >
                  {granted.map((w) => {
                    const hasFace = w.faceRegistered === true;
                    return (
                      <li
                        key={w.id}
                        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5 text-[13px] text-slate-900"
                      >
                        {hasFace ? (
                          <button
                            type="button"
                            disabled={busy}
                            aria-pressed={selected ? selected.id === w.id : false}
                            className={`min-w-0 cursor-pointer rounded text-left font-medium underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:cursor-not-allowed disabled:opacity-50 [overflow-wrap:anywhere] ${
                              selected && selected.id === w.id
                                ? 'text-sky-800 underline'
                                : 'text-slate-900'
                            }`}
                            onClick={() => {
                              setClearedNoticeScope(null);
                              setWorkerChoice({ scope: workerScope, id: w.id });
                            }}
                          >
                            {workerLabel(w)}
                          </button>
                        ) : (
                          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                            {workerLabel(w)}
                          </span>
                        )}
                        {!hasFace && (
                          <>
                            {' '}
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-900">
                              {t('cameraZonePolicy.noRegisteredFace')}
                            </span>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {hasUnregisteredGranted && (
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
                    {t('cameraZonePolicy.noRegisteredFaceHint')}
                  </p>
                )}
              </>
            ) : (
              <p className="mt-1 text-[13px] text-slate-500">{t('cameraZonePolicy.noneGranted')}</p>
            )}
          </div>
        </>
      )}
    </div>
  );
  return (
    <section
      aria-label={t('cameraZonePolicy.title')}
      className="rounded-lg border border-slate-200/90 bg-white"
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5 px-3.5 py-2.5 sm:px-4">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <IconShield className="h-4 w-4 shrink-0 text-slate-500" />
            <h4 className="text-sm font-semibold tracking-[-0.01em] text-slate-950">
              {t('cameraZonePolicy.title')}
            </h4>
          </div>
          {mode !== 'create' && zone && zoneMatchesSite && (
            <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] text-slate-700">
              <span className="min-w-0 font-semibold text-slate-950 [overflow-wrap:anywhere]">
                {zone.name}
              </span>
              {zoneCode && (
                <span
                  data-testid="camera-zone-scope-code"
                  className="min-w-0 font-mono text-xs text-slate-500 [overflow-wrap:anywhere]"
                >
                  {zoneCode}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                <span
                  aria-hidden="true"
                  className={
                    zone.restrictionPolicy === 'PROHIBITED_FOR_ALL'
                      ? 'h-1.5 w-1.5 rounded-full bg-rose-500'
                      : zone.restrictionPolicy === 'AUTHORIZATION_REQUIRED'
                        ? 'h-1.5 w-1.5 rounded-full bg-amber-500'
                        : 'h-1.5 w-1.5 rounded-full bg-emerald-500'
                  }
                />
                {t(`cameraZonePolicy.${zone.restrictionPolicy}`)}
              </span>
              {zone.configurationLocked && (
                <span
                  data-testid="camera-zone-policy-locked-badge"
                  className="inline-flex items-center rounded bg-slate-200/75 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700"
                >
                  {t('cameraZonePolicy.lockedBadge')}
                </span>
              )}
            </p>
          )}
        </div>
        {/* Keep the opener mounted so Dialog can restore keyboard focus on close. */}
        <div hidden={mode !== null} className={mode ? 'hidden' : 'flex flex-wrap gap-2'}>
          {zone && (
            <button
              type="button"
              className={buttonClass}
              disabled={busy || !zoneMatchesSite || zone.configurationLocked}
              onClick={() => {
                save.reset();
                setPolicy(zone.restrictionPolicy);
                setMode('edit');
              }}
            >
              {t('cameraZonePolicy.edit')}
            </button>
          )}
          <button
            type="button"
            className={buttonClass}
            disabled={busy || !hasScope}
            onClick={() => {
              save.reset();
              setName('');
              setPolicy('NONE');
              setMode('create');
            }}
          >
            {t('cameraZonePolicy.create')}
          </button>
        </div>
      </div>
      {!mode && hasZoneSiteMismatch && (
        <div className="border-t border-slate-200/80 px-4 py-3 sm:px-5">
          <p
            role="alert"
            className="flex items-start gap-2 rounded-lg bg-rose-50/80 px-3 py-2 text-[13px] text-rose-950 ring-1 ring-inset ring-rose-200/80"
          >
            <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{t('cameraZonePolicy.scopeMismatch')}</span>
          </p>
        </div>
      )}
      {!mode && zoneMatchesSite && zone && (
        <div className="grid gap-2 border-t border-slate-200/80 bg-slate-50/50 px-3.5 py-2 text-xs sm:grid-cols-2 sm:gap-4 sm:px-4">
          <p
            className={
              zone.restrictionPolicy === 'PROHIBITED_FOR_ALL'
                ? 'flex items-start gap-2 leading-relaxed text-rose-900'
                : 'leading-relaxed text-slate-600'
            }
          >
            {zone.restrictionPolicy === 'PROHIBITED_FOR_ALL' && (
              <IconAlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
            )}
            <span>{t(`cameraZonePolicy.hint.${zone.restrictionPolicy}`)}</span>
          </p>
          <div className="flex flex-wrap items-center gap-1.5 text-slate-600">
            <IconHardHat className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            <strong className="font-semibold text-slate-800">
              {t('cameraZonePolicy.zonePpe')}
            </strong>
            {!zone.requiredPpe.length && <span>{t('cameraZonePolicy.noPpe')}</span>}
            {zone.requiredPpe.map((item) => (
              <span
                key={item}
                className="rounded bg-slate-200/70 px-1.5 py-0.5 text-xs font-medium text-slate-800"
              >
                {formatPpeLabel(item, t)}
              </span>
            ))}
          </div>
        </div>
      )}
      {!mode && zoneMatchesSite && zone?.configurationLocked && (
        <p className="border-t border-slate-200/80 px-4 py-2 text-xs leading-relaxed text-slate-500 sm:px-5">
          {t('cameraZonePolicy.locked')}
        </p>
      )}
      {showMissingScopeForAuthZone && (
        <div className="border-t border-slate-200/80 px-4 py-3 sm:px-5">
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg bg-amber-50/80 px-3 py-2 text-[13px] text-amber-950 ring-1 ring-inset ring-amber-200/80"
          >
            <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>{t('cameraZonePolicy.missingScope')}</span>
          </div>
        </div>
      )}
      {picker}
      {requiresPermission && disabled && (
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200/80 px-4 py-3 sm:px-5">
          <button type="button" disabled className={buttonClass}>
            {t('cameraZonePolicy.grant')}
          </button>
          <p className="text-[13px] text-slate-600">{t('cameraZonePolicy.finishDrawing')}</p>
        </div>
      )}
      {mode && (
        <Dialog
          open
          title={mode === 'create' ? t('cameraZonePolicy.newTitle') : t('cameraZonePolicy.edit')}
          description={mode === 'edit' ? zone?.name : undefined}
          onClose={() => {
            if (!busy) {
              save.reset();
              setMode(null);
            }
          }}
        >
          <form
            className="space-y-3 border-t border-slate-200 pt-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSave) save.mutate();
            }}
          >
            {mode === 'create' && (
              <label className="block text-xs font-semibold">
                {t('cameraZonePolicy.name')}
                <input
                  required
                  maxLength={255}
                  value={name}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
                />
              </label>
            )}
            <ZoneAccessPolicyField policy={policy} onChange={setPolicy} disabled={busy} />
            {dialogPreviewsWorkers && (
              <div
                data-testid="camera-zone-dialog-enrolled-preview"
                className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/75 p-3 text-xs text-slate-700"
              >
                <p className="font-semibold text-slate-900">
                  {t('cameraZonePolicy.dialogEnrolledTitle', {
                    count: setup.isSuccess ? enrolled.length : 0,
                  })}
                </p>
                {setup.isPending ? (
                  <p role="status" className="text-slate-500">
                    {tr('site_access_setup_view.loading_site_access_setup')}
                  </p>
                ) : setup.isError ? (
                  <p role="alert" className="text-rose-700">
                    {userErrorMessage(setup.error)}
                  </p>
                ) : enrolled.length === 0 ? (
                  <p className="leading-relaxed text-slate-600">
                    {t('cameraZonePolicy.dialogEnrolledEmpty')}
                  </p>
                ) : (
                  <ul className="max-h-36 divide-y divide-slate-200/70 overflow-auto rounded-lg border border-slate-200/80 bg-white px-2.5">
                    {enrolled.map((worker) => {
                      const hasZoneAccess = Boolean(
                        mode === 'edit' &&
                        scoped &&
                        evaluateWorkerZoneAccessReadiness(scoped, worker.id, now)
                          .hasActiveConfiguredPermission,
                      );
                      return (
                        <li
                          key={worker.id}
                          className="flex flex-wrap items-center justify-between gap-2 py-1.5"
                        >
                          <span className="min-w-0 font-medium text-slate-900 [overflow-wrap:anywhere]">
                            {workerLabel(worker)}
                          </span>
                          <span
                            className={
                              mode === 'edit'
                                ? hasZoneAccess
                                  ? 'rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800'
                                  : 'rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600'
                                : 'rounded bg-sky-50 px-1.5 py-0.5 text-[11px] font-medium text-sky-800'
                            }
                          >
                            {mode === 'edit'
                              ? t(
                                  hasZoneAccess
                                    ? 'cameraZonePolicy.dialogEnrolledHasAccess'
                                    : 'cameraZonePolicy.dialogEnrolledNoAccess',
                                )
                              : t('cameraZonePolicy.dialogEnrolledFaceReady')}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="leading-relaxed text-slate-500">
                  {t(
                    mode === 'create'
                      ? 'cameraZonePolicy.draft'
                      : 'cameraZonePolicy.dialogEnrolledEditHint',
                  )}
                </p>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => {
                  setMode(null);
                }}
              >
                {t('cameraZonePolicy.cancel')}
              </button>
              <button
                type="submit"
                className="inline-flex min-h-11 sm:min-h-9 cursor-pointer items-center justify-center rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!canSave}
              >
                {mode === 'create' ? t('cameraZonePolicy.create') : t('cameraZonePolicy.save')}
              </button>
            </div>
            {save.error && (
              <p role="alert" className="text-sm text-red-700">
                {userErrorMessage(save.error)}
              </p>
            )}
          </form>
        </Dialog>
      )}
      {save.isSuccess && (
        <p
          role="status"
          className="border-t border-slate-200/80 px-4 py-2.5 text-xs font-medium text-emerald-800 sm:px-5"
        >
          {t('cameraZonePolicy.saved')}
        </p>
      )}
    </section>
  );
}
