import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
const en = {
  'cameraSource.applyExplanation':
    'After saving the source, apply this configuration to start AI. You can edit regions and PPE separately.',
  'cameraSource.savedConfiguration': 'Saved monitoring configuration',
  'cameraSource.reportedDiffBadge': 'AI last reported v{{version}}',
  'cameraSource.notYetConfirmedBadge': 'Not yet confirmed by AI',
  'cameraSource.completeSetupFirst':
    'Complete monitoring areas and PPE to apply AI rules. You can check the connection and watch live video without Zone or PPE setup.',
  'cameraSource.openRegionsAction': 'Open observation regions',
  'cameraSource.browserReferenceNeeded':
    'Capture a reference image in step 2, then save PPE in step 3. Keep the webcam tab open.',
  'cameraSource.browserPolicyNeeded':
    'Initialize PPE in step 3 to start AI. Keep the webcam tab open.',
  'cameraSource.openPpeAction': 'Open PPE policy',
  'cameraSource.openSourceAction': 'Check camera connection',
  'cameraSource.resume': 'Apply saved configuration',
  'cameraSource.resuming': 'Applying saved configuration…',
  'cameraSource.resumeCurrentConfig': 'Apply current configuration',
  'cameraSource.retryResume': 'Retry the same request',
  'cameraSource.resumeError':
    'The result was not confirmed. Retry the same request to check its saved result; an uncertain or superseded operation requires reconciliation.',
  'cameraSource.resumeKnownConflictStale':
    'The saved camera configuration or active source owner changed before this request ran. Camera status and configuration have been refreshed — apply the current configuration to send a new request.',
  'cameraSource.resumeKnownConflictPpeRequired':
    'Camera PPE policy must be initialized and saved before applying this configuration. Camera status has been refreshed — complete PPE policy setup first, then apply the current configuration.',
  'cameraSource.resumeKnownConflictBrowserUplink':
    'An active browser camera stream is currently using this camera. Stop the browser stream first, then apply the current physical source configuration.',
  'cameraSource.resumeHelp':
    'Start a new monitoring session using the saved PPE and regions. This keeps the saved video source and view; edits in the connection form are not applied.',
  'cameraSource.resumeStarted':
    'Check configuration status and live frames in the camera panel. A started session alone does not confirm monitoring is ready.',
  'cameraSource.browserAutoApplyNote':
    'Saved settings apply automatically to the active browser stream once loaded. Uploading video alone does not confirm the configuration is applied.',
  'cameraSource.browserStartToApplyNote':
    'Start streaming from this browser so saved settings can apply automatically, then check configuration status below.',
  'cameraSource.browserStoppingNote': 'Stopping the browser stream before switching source…',
  'cameraSource.browserCheckStatus': 'Check configuration status',
  'cameraSource.browserCheckingStatus': 'Checking configuration status…',
  'cameraSource.browserAckCheckingNote':
    'Checking AI status. Uploading video does not confirm that settings have applied.',
  'cameraSource.browserConfigConfirmed':
    'Saved configuration confirmation received for this camera.',
  'cameraSource.title': 'Connect camera',
  'cameraSource.stepFlowHint': 'Choose source · Test · Connect',
  'cameraSource.groupLive': 'Live video sources',
  'cameraSource.groupSecondary': 'Recorded video testing',
  'cameraSource.badgeUnavailable': 'Unavailable',
  'cameraSource.badgeFeatureDisabled': 'Disabled on server',
  'cameraSource.badgeBoundToOtherSource': 'Connected to another source',
  'cameraSource.badgeStaticPreview': 'Dedicated preview source',
  'cameraSource.badgeStatusError': 'Status check failed',
  'cameraSource.badgeBrowserReady': 'Browser uplink',
  'cameraSource.badgeReplay': 'Demo · Replay',
  'cameraSource.statusConnected': 'Activation acknowledged',
  'cameraSource.statusBrowserUploading': 'Uploading browser feed',
  'cameraSource.statusTested': 'Test preview ready',
  'cameraSource.statusNotConnected': 'Source not checked',
  'cameraSource.statusChecking': 'Checking…',
  'cameraSource.apply': 'Save and activate source',
  'cameraSource.retryApply': 'Retry source activation',
  'cameraSource.applying': 'Stopping previous source and activating…',
  'cameraSource.sharedPersistenceNote':
    'Uses the same saved physical source on all devices. Replacing it needs confirmation.',
  'cameraSource.confirmApplyPrompt':
    'Replace the shared video source for {{camera}}? This stops the previous source and requires taking a fresh reference image to review monitoring areas.',
  'cameraSource.confirmApplyBtn': 'Confirm source replacement',
  'cameraSource.cancelApplyConfirm': 'Cancel',
  'cameraSource.changeSource': 'Change video source',
  'cameraSource.hideChangeSource': 'Hide source options',
  'cameraSource.running':
    'Source is running (does not prove ongoing live monitoring). Watch live now without Zone or PPE setup.',
  'cameraSource.watchLive': 'Watch live video',
  'cameraSource.connectedWatchBody': 'Source connected. Watch live now without Zone or PPE setup.',
  'cameraSource.nextConfigureRegions': 'Configure monitoring areas',
  'cameraSource.applyError':
    'Activation was not confirmed. Check the current camera connection status before retrying; the previous source may have stopped.',
  'cameraSource.applyConflictError':
    'Could not activate this source because the camera source or state changed. Test the connection again before activating.',
  'cameraSource.intro':
    'Choose a video input and test the connection for this camera. Saving a camera name does not connect its video.',
  'cameraSource.host': 'Camera processing computer',
  'cameraSource.offline': 'unavailable',
  'cameraSource.chooseHost': 'Choose a camera processing computer',
  'cameraSource.connectionDetailsToggle': 'Connection details',
  'cameraSource.connectionDetailsNeeded': 'Selection needed',
  'cameraSource.technicalHostId': 'Host ID: {{id}}',
  'cameraSource.technicalRevision': 'Source rev {{revision}}',
  'cameraSource.multipleHostsPrompt':
    'More than one camera processing computer is available for this site. Choose one in Connection details before testing this camera.',
  'cameraSource.chooseConnectionAction': 'Choose connection',
  'cameraSource.hostHelpToggle': 'Where are devices read?',
  'cameraSource.hostHelp':
    'The camera processing computer runs SmartSite to process connected cameras and must stay online. USB cameras and recorded videos are read on that computer, not on every device opening this website.',
  'cameraSource.WEBCAM': 'USB camera connected at site',
  'cameraSource.WEBCAMHelp': 'Plugged into site processing PC, not this browser.',
  'cameraSource.RTSP': 'IP camera / RTSP',
  'cameraSource.RTSPHelp': 'Network stream via RTSP address and credentials.',
  'cameraSource.VIDEO': 'Recorded video',
  'cameraSource.VIDEOHelp': 'Secondary demo playback only, never live.',
  'cameraSource.BROWSER': 'This browser camera',
  'cameraSource.BROWSERHelp': 'Browser webcam streaming is currently unavailable for this camera.',
  'cameraSource.BROWSERFeatureDisabledHelp': 'Browser webcam streaming is disabled on this server.',
  'cameraSource.BROWSERBoundPhysicalHelp':
    'This camera is already connected to an IP/RTSP or site USB source.',
  'cameraSource.BROWSERStaticPreviewHelp': 'This camera uses a dedicated preview source.',
  'cameraSource.BROWSERStatusErrorHelp': 'Could not check browser camera availability right now.',
  'cameraSource.BROWSERAccessDeniedHelp':
    'Your current session cannot check browser camera availability.',
  'cameraSource.BROWSERReadyHelp': 'Built-in or USB camera on the computer opening this page.',
  'cameraSource.browserUplinkScope':
    'Start streaming and allow camera access. Then choose your built-in or USB camera from the camera list. Keep this tab open while monitoring.',
  'cameraSource.browserLocalCameraLabel': 'Local browser webcam',
  'cameraSource.browserDefaultCameraOption': 'Default webcam on this browser',
  'cameraSource.browserStartAction': 'Start streaming from this browser',
  'cameraSource.browserStarting': 'Starting browser camera…',
  'cameraSource.browserStopAction': 'Stop streaming',
  'cameraSource.browserInactiveNotice':
    'Camera is disabled — enable it in camera settings before streaming from this browser.',
  'cameraSource.browserLeaseHeldHeading': 'Another session is currently streaming this camera',
  'cameraSource.browserLeaseHeldBody':
    'Stop the active browser stream on the other session or wait for its lease to expire before starting here.',
  'cameraSource.browserViewDimensionsChangedHeading': 'Camera frame dimensions changed',
  'cameraSource.browserViewDimensionsChangedBody':
    'This browser camera is sending a different frame shape than the saved monitoring reference, so streaming stopped and the previous view was retired. Step 1: start streaming from this browser again. Step 2: once the preview is running, open reference & monitoring regions to capture a fresh reference image and re-confirm active regions.',
  'cameraSource.browserViewDimensionsChangedAction':
    'Update reference & regions (restart preview first)',
  'cameraSource.browserPreviewCaption': 'Local browser feed for {{camera}}',
  'cameraSource.browserTelemetry': 'Uploaded #{{sent}} · Skipped {{dropped}}',
  'cameraSource.browserHonestNote':
    'Keep this tab open to maintain the stream. Uploading frames to server alone does not prove AI detections or applied monitoring rules.',
  'cameraSource.browserStoppedNotice':
    'Browser camera stopped and local camera tracks were released.',
  'cameraSource.browserErrUnsupported':
    'This browser does not support webcam capture here. Open SmartSite over HTTPS or localhost.',
  'cameraSource.browserErrPermissionDenied':
    'Camera permission was denied in this browser. Allow webcam access and try again.',
  'cameraSource.browserErrNotFound':
    'Selected browser webcam was not found. Connect a camera or choose another webcam.',
  'cameraSource.browserErrDeviceBusy':
    'Could not open this browser webcam. Close other apps using the camera and retry.',
  'cameraSource.browserErrTrackEnded':
    'Browser webcam disconnected. Reconnect the camera and start streaming again.',
  'cameraSource.browserErrLeaseExpired':
    'The browser stream lease expired. Start streaming again to resume.',
  'cameraSource.browserErrFrameTooLarge':
    'Captured frame exceeded the server size limit. Lower lighting noise or retry.',
  'cameraSource.browserErrRateLimited':
    'Upload rate was throttled temporarily; the next frame will retry automatically.',
  'cameraSource.browserErrUploadFailed':
    'Could not upload frames from this browser. Check your network connection and retry.',
  'cameraSource.stage2BrowserUploading': 'Browser feed uploading (frame #{{count}})',
  'cameraSource.webcamScope':
    'Choose a registered USB camera at this site, not this browser’s webcam.',
  'cameraSource.videoScope':
    'Secondary testing option · Recorded playback of approved demo clips only. Cannot activate live monitoring or upload new files here.',
  'cameraSource.browserUnavailableHeading':
    'Browser camera streaming is currently unavailable for this camera',
  'cameraSource.browserUnavailable':
    'This server did not report why browser streaming is unavailable for this camera — it may be disabled on the server or this camera may already be connected to another video source. This page will not ask for camera permission or substitute a site USB device (such as webcam0) from the connected processing machine — not the computer you are viewing this page on. Manage an existing IP/RTSP or site USB source, or register a separate camera for browser streaming.',
  'cameraSource.browserFeatureDisabledHeading': 'Browser camera upload is disabled on this server',
  'cameraSource.browserFeatureDisabledBody':
    'Browser camera upload is turned off in server settings, so this page will not ask for camera permission or substitute a site USB device (such as webcam0) from the connected processing machine — not the computer you are viewing this page on. Use a USB camera connected at the site or an IP/RTSP camera instead.',
  'cameraSource.browserPhysicalBoundHeading':
    'This camera is already connected to another video source',
  'cameraSource.browserPhysicalBoundBody':
    'This camera is already connected to an existing IP/RTSP or site USB source, so browser webcam streaming is locked here to protect the active source binding. Keep managing it under IP camera / RTSP or USB camera at site, or register a separate camera to stream from a laptop or USB webcam in this browser.',
  'cameraSource.viewPhysicalSourceAction': 'View IP camera / RTSP source',
  'cameraSource.viewSiteWebcamSourceAction': 'View USB camera at site',
  'cameraSource.managePhysicalSourceAction': 'Manage connected camera source',
  'cameraSource.browserStaticPreviewHeading': 'This camera uses a dedicated preview source',
  'cameraSource.browserStaticPreviewBody':
    'This camera is routed to a dedicated preview source rather than browser webcam upload. Register a separate camera if you want to stream from a laptop or USB webcam in this browser.',
  'cameraSource.browserStatusErrorHeading': 'Could not check browser camera availability',
  'cameraSource.browserStatusErrorBody':
    'A temporary server or network error prevented checking whether this camera accepts browser webcam streaming. Your browser webcam was not rejected — retry checking status in a moment.',
  'cameraSource.retryBrowserStatus': 'Retry status check',
  'cameraSource.browserAccessDeniedHeading': 'Cannot verify browser camera permission',
  'cameraSource.browserAccessDeniedBody':
    'Your current session does not have permission to check browser camera availability for this camera. Refresh your session or verify site access.',
  'cameraSource.device': 'Device',
  'cameraSource.chooseDevice': 'Choose a connected camera',
  'cameraSource.video': 'Video',
  'cameraSource.chooseVideo': 'Choose an approved video',
  'cameraSource.endpoint': 'RTSP URL',
  'cameraSource.endpointExample': 'rtsp://192.168.1.50:554/stream1',
  'cameraSource.username': 'Camera username',
  'cameraSource.password': 'Camera password',
  'cameraSource.rtspValidationError':
    'Enter rtsp:// or rtsps:// with the camera IP, port and stream path. This connection currently requires an IP address. Enter the camera account in the fields below.',
  'cameraSource.credentialHelp':
    'Processing host must reach this camera on its private LAN (not from cloud). Credentials stay out of names and alerts.',
  'cameraSource.test': 'Test connection',
  'cameraSource.testing': 'Testing connection…',
  'cameraSource.cancel': 'Cancel test',
  'cameraSource.refresh': 'Check connection again',
  'cameraSource.refreshing': 'Checking connection…',
  'cameraSource.loading': 'Checking camera connection…',
  'cameraSource.prerequisiteLabel': 'Prerequisite',
  'cameraSource.noHostsHeading': 'No camera connection is set up for this site',
  'cameraSource.noHosts':
    'Registering a camera only saves its details and does not connect video. Ask your operator to assign a camera processing computer to this site, then check again.',
  'cameraSource.hostFetchErrorHeading': 'Could not check camera connection',
  'cameraSource.hostFetchError':
    'Could not check the camera connection right now. Retry or verify your network connection.',
  'cameraSource.retryHosts': 'Retry',
  'cameraSource.allHostsOfflineHeading': 'Cannot connect this camera yet',
  'cameraSource.allHostsOffline':
    'Cannot connect a video source for this camera right now. Keep this saved camera record, check the connection again, or inspect technical details below. Live video is separate from applied AI rules.',
  'cameraSource.unboundHeading': 'Camera is not connected to a video source yet',
  'cameraSource.unboundBody':
    'This camera record is saved, but no video source is assigned to it yet. Ask your operator to assign a source, then check again.',
  'cameraSource.agentUnavailableHeading': 'Camera processing service is currently unreachable',
  'cameraSource.agentUnavailableBody':
    'Video source connection is temporarily unavailable. Keep this saved camera record, check the network connection, and try checking again.',
  'cameraSource.browserAlternativeNote':
    'Physical RTSP, USB, and recorded sources require a reachable trusted processing host authorized for this camera. To stream immediately from this browser device instead, switch to This browser camera.',
  'cameraSource.switchToBrowserCamera': 'Use this browser camera',
  'cameraSource.technicalDetailsToggle': 'Technical details',
  'cameraSource.reasonShort.CAMERA_UNBOUND': 'not assigned',
  'cameraSource.reasonShort.AGENT_UNAVAILABLE': 'unreachable',
  'cameraSource.reasonDetail.CAMERA_UNBOUND': 'CAMERA_UNBOUND · No video source assigned',
  'cameraSource.reasonDetail.AGENT_UNAVAILABLE':
    'AGENT_UNAVAILABLE · Camera processing service unreachable',
  'cameraSource.reasonDetail.UNKNOWN': 'Unavailable (reason unspecified)',
  'cameraSource.unboundSelected':
    'This camera is not connected to a video source yet on the selected connection. Ask your operator to assign it, then check again.',
  'cameraSource.agentUnavailableSelected':
    'Camera source connection is temporarily unavailable on the selected host. Keep this saved camera record and try checking again in a moment.',
  'cameraSource.testOnlyNote':
    'This connection is test-only (cannot activate live monitoring here).',
  'cameraSource.emptyWebcams':
    'No USB webcams found on the connected processing computer. Plug in a USB camera there or switch to IP camera / RTSP.',
  'cameraSource.emptyVideos': 'No approved videos found on the connected processing computer.',
  'cameraSource.inactiveBadge': 'Disabled · Test only',
  'cameraSource.inactiveBadgeBlocked': 'Disabled',
  'cameraSource.inactivePrepNotice':
    'Camera is disabled — you can test a connection now, then enable it in settings to activate live monitoring.',
  'cameraSource.inactiveBlockedNotice':
    'Camera is disabled — enabling it alone will not connect video until this camera has an available connection.',
  'cameraSource.inactiveEnableToActivate':
    'Connection preview succeeded, but this camera is Disabled in configuration. Enable the camera in settings first before activating a live video source.',
  'cameraSource.unavailable':
    'Cannot connect this camera through the selected camera processing computer right now. This camera may not be assigned yet or could not be reached. Check again or verify the camera connection assignment.',
  'cameraSource.unsupported': 'This source type is not enabled on the selected connection.',
  'cameraSource.error':
    'Could not test this source. Check the selected device, network address and camera credentials.',
  'cameraSource.busy':
    'The processing host is busy or has no free camera slot. Wait for the current test to finish or check the host assignment.',
  'cameraSource.rtspRejected':
    'The RTSP address was not accepted. Check the port, stream path and whether the camera host allows this address.',
  'cameraSource.rtspTimeout':
    'The connection test timed out. Check whether the processing host can reach the camera’s IP address and RTSP port, then retry.',
  'cameraSource.probeUnavailable':
    'The camera service is unavailable right now. Keep this saved camera record, check the host connection, and retry the test.',
  'cameraSource.forbidden':
    'Your session no longer permits camera setup at this site. Refresh your session before continuing.',
  'cameraSource.preview': 'Test image from {{camera}}',
  'cameraSource.tested': 'Connection test succeeded',
  'cameraSource.notApplied':
    'Connection tested; no source changes have been applied by this test. The running monitoring configuration is unchanged.',
  'cameraSource.replay': 'RECORDED VIDEO · REPLAY',
  'cameraSource.live': 'LIVE SOURCE',
  'cameraSource.expired': 'This test has expired. Test the source again before applying it.',
  'cameraSource.next':
    'After connecting the source, you can watch live video immediately — drawing observation regions and setting PPE requirements are optional steps you can do anytime.',
  'cameraSource.stagesLabel': 'Connection and activation stages',
  'cameraSource.stage1Label': '1 · Registered camera',
  'cameraSource.stage1Done': '{{name}} (metadata v{{version}})',
  'cameraSource.stage1MetaOnly': 'Naming does not connect video or monitoring.',
  'cameraSource.stage2Label': '2 · Tested connection',
  'cameraSource.stage2Idle': 'Not tested yet',
  'cameraSource.stage2Pending': 'Testing video stream…',
  'cameraSource.stage2Error': 'Test failed — running setup unchanged',
  'cameraSource.stage2Expired': 'Test receipt expired — retest required',
  'cameraSource.stage2Live': 'LIVE preview verified (unsaved)',
  'cameraSource.stage2Replay': 'REPLAY clip verified (preview only)',
  'cameraSource.stage3Label': '3 · Saved configuration',
  'cameraSource.stage3Value': 'Backend v{{version}}',
  'cameraSource.stage3Note': 'PPE & regions stored on server only.',
  'cameraSource.stage4Label': '4 · Applied configuration',
  'cameraSource.stage4Running': 'New live source activated',
  'cameraSource.stage4Resumed': 'Saved config v{{version}} requested',
  'cameraSource.stage4ReplayLocked': 'Replay preview cannot turn live monitoring on',
  'cameraSource.stage4CheckBelow': 'Check configuration status below',
  'cameraSource.replayNoLiveApply':
    'Recorded video is verified as REPLAY for offline review only and cannot be activated as a live AI source.',
  'cameraSource.liveExpiresIn': 'Receipt active (~{{seconds}}s left)',
  'cameraSource.appliedConfirmedBadge': 'Confirmed by AI',
  'cameraSource.appliedConfirmedNote':
    'AI has confirmed v{{version}}. Edit regions or PPE to save a newer version before applying again. Confirmation alone does not prove live video or detection accuracy.',
  'cameraSource.resumeSentWaiting': 'Request sent · waiting for AI',
  'cameraSource.refreshReceipt': 'Refresh AI status',
  'cameraSource.cameraInactiveGuidance':
    'Camera is disabled in configuration. Enable it in camera settings before applying.',
  'cameraSource.viewRecoveryGuidance':
    'Camera reference view needs review. Open observation regions to capture a new image. If there is no picture, check the camera connection.',
  'cameraSource.rejectedConfigGuidance':
    'AI could not apply v{{version}}. Review observation regions, PPE policy, or camera connection, then save changes before applying again.',
  'cameraSource.rejectedSessionGuidance':
    'AI session for v{{version}} is unavailable; saved settings are kept. Check camera connection or apply saved configuration — live video is separate from AI analysis.',
  'cameraSource.hostUnavailableKeepRecord':
    'Keep this saved camera record and retry. Live video and AI rule application are checked separately.',
};
const vi: Record<keyof typeof en, string> = {
  'cameraSource.endpointExample': 'rtsp://192.168.1.50:554/stream1',
  'cameraSource.applyExplanation':
    'Đã lưu nguồn hình? Chọn “Áp dụng cấu hình đã lưu” để chạy AI. Bạn có thể chỉnh vùng và PPE riêng.',
  'cameraSource.savedConfiguration': 'Cấu hình giám sát đã lưu',
  'cameraSource.reportedDiffBadge': 'AI đang báo cáo v{{version}}',
  'cameraSource.notYetConfirmedBadge': 'AI chưa xác nhận',
  'cameraSource.completeSetupFirst':
    'Hoàn tất vùng giám sát và PPE để áp dụng quy tắc AI. Bạn có thể kiểm tra kết nối và xem trực tiếp mà không cần thiết lập vùng hay PPE.',
  'cameraSource.openRegionsAction': 'Mở vùng quan sát',
  'cameraSource.browserReferenceNeeded':
    'Ở bước 2, chọn “Lấy ảnh cấu hình”, sau đó lưu PPE ở bước 3. Giữ tab phát webcam mở.',
  'cameraSource.browserPolicyNeeded':
    'Khởi tạo chính sách PPE ở bước 3 để bật AI. Giữ tab phát webcam mở.',
  'cameraSource.openPpeAction': 'Mở chính sách PPE',
  'cameraSource.openSourceAction': 'Kiểm tra kết nối camera',
  'cameraSource.resume': 'Áp dụng cấu hình đã lưu',
  'cameraSource.resuming': 'Đang áp dụng cấu hình đã lưu…',
  'cameraSource.resumeCurrentConfig': 'Áp dụng cấu hình hiện tại',
  'cameraSource.retryResume': 'Thử lại cùng yêu cầu',
  'cameraSource.resumeError':
    'Chưa xác nhận được kết quả. Thử lại cùng yêu cầu để kiểm tra kết quả đã lưu; thao tác chưa rõ trạng thái hoặc đã bị thay thế cần được đối chiếu.',
  'cameraSource.resumeKnownConflictStale':
    'Cấu hình camera đã lưu hoặc phiên nguồn hiện tại đã thay đổi trước khi yêu cầu này chạy. Trạng thái và cấu hình camera đã được làm mới — hãy bấm áp dụng cấu hình hiện tại để gửi yêu cầu mới.',
  'cameraSource.resumeKnownConflictPpeRequired':
    'Cần khởi tạo và lưu chính sách PPE của camera trước khi áp dụng cấu hình này. Trạng thái camera đã được làm mới — hãy hoàn tất thiết lập chính sách PPE trước rồi áp dụng lại.',
  'cameraSource.resumeKnownConflictBrowserUplink':
    'Camera này đang phát luồng trực tiếp từ trình duyệt. Hãy dừng luồng trình duyệt trước rồi áp dụng cấu hình nguồn vật lý hiện tại.',
  'cameraSource.resumeHelp':
    'Bắt đầu phiên giám sát mới với PPE và vùng đã lưu. Giữ nguồn hình và góc nhìn hiện tại; không áp dụng các chỉnh sửa trong mẫu kết nối.',
  'cameraSource.resumeStarted':
    'Kiểm tra trạng thái cấu hình và ảnh trực tiếp tại bảng camera. Phiên đã bắt đầu chưa có nghĩa giám sát đã sẵn sàng.',
  'cameraSource.browserAutoApplyNote':
    'Cấu hình đã lưu tự áp dụng cho luồng trình duyệt đang phát khi hệ thống xử lý tải xong. Đang gửi hình chưa tự chứng minh cấu hình đã được áp dụng.',
  'cameraSource.browserStartToApplyNote':
    'Hãy bắt đầu phát từ trình duyệt này để cấu hình đã lưu tự áp dụng, sau đó kiểm tra trạng thái cấu hình bên dưới.',
  'cameraSource.browserStoppingNote': 'Đang dừng luồng trình duyệt trước khi chuyển nguồn…',
  'cameraSource.browserCheckStatus': 'Kiểm tra trạng thái cấu hình',
  'cameraSource.browserCheckingStatus': 'Đang kiểm tra trạng thái cấu hình…',
  'cameraSource.browserAckCheckingNote':
    'Đang kiểm tra trạng thái AI. Cấu hình sẽ tự áp dụng khi AI tải xong.',
  'cameraSource.browserConfigConfirmed':
    'Đã nhận xác nhận áp dụng cho phiên bản cấu hình hiện tại của camera này.',
  'cameraSource.title': 'Kết nối camera',
  'cameraSource.stepFlowHint': 'Chọn nguồn · Kiểm tra · Kết nối',
  'cameraSource.groupLive': 'Nguồn hình trực tiếp',
  'cameraSource.groupSecondary': 'Chạy thử bằng video',
  'cameraSource.badgeUnavailable': 'Không khả dụng',
  'cameraSource.badgeFeatureDisabled': 'Đang tắt trên máy chủ',
  'cameraSource.badgeBoundToOtherSource': 'Đã gắn nguồn khác',
  'cameraSource.badgeStaticPreview': 'Nguồn xem trước riêng',
  'cameraSource.badgeStatusError': 'Lỗi kiểm tra',
  'cameraSource.badgeBrowserReady': 'Từ trình duyệt',
  'cameraSource.badgeReplay': 'Chạy thử · Phát lại',
  'cameraSource.statusConnected': 'Đã ghi nhận kích hoạt',
  'cameraSource.statusBrowserUploading': 'Đang gửi hình từ trình duyệt',
  'cameraSource.statusTested': 'Đã có ảnh kiểm tra',
  'cameraSource.statusNotConnected': 'Chưa kiểm tra nguồn',
  'cameraSource.statusChecking': 'Đang kiểm tra',
  'cameraSource.apply': 'Lưu và kích hoạt nguồn',
  'cameraSource.retryApply': 'Thử kích hoạt lại nguồn',
  'cameraSource.applying': 'Đang dừng nguồn cũ và kích hoạt…',
  'cameraSource.sharedPersistenceNote':
    'Camera giữ một nguồn chung trên mọi máy. Đổi nguồn cần xác nhận và kiểm tra lại vùng giám sát.',
  'cameraSource.confirmApplyPrompt':
    'Xác nhận đổi nguồn hình dùng chung cho {{camera}}? Thao tác này sẽ dừng nguồn cũ và yêu cầu lấy ảnh tham chiếu mới để rà soát lại vùng giám sát.',
  'cameraSource.confirmApplyBtn': 'Xác nhận đổi nguồn',
  'cameraSource.cancelApplyConfirm': 'Hủy',
  'cameraSource.changeSource': 'Đổi nguồn hình',
  'cameraSource.hideChangeSource': 'Ẩn chọn nguồn',
  'cameraSource.running': 'Nguồn đang chạy. Xem trực tiếp ngay — chưa cần thiết lập vùng hay PPE.',
  'cameraSource.watchLive': 'Xem trực tiếp',
  'cameraSource.connectedWatchBody':
    'Đã kết nối nguồn. Xem trực tiếp ngay — chưa cần thiết lập vùng hay PPE.',
  'cameraSource.nextConfigureRegions': 'Cấu hình vùng giám sát',
  'cameraSource.applyError':
    'Chưa xác nhận được kích hoạt. Kiểm tra trạng thái kết nối camera trước khi thử lại; nguồn cũ có thể đã dừng.',
  'cameraSource.applyConflictError':
    'Không thể kích hoạt nguồn này vì nguồn hoặc trạng thái camera đã thay đổi. Hãy kiểm tra kết nối lại trước khi kích hoạt.',
  'cameraSource.intro':
    'Chọn nguồn hình và kiểm tra kết nối cho camera này. Lưu tên camera chưa đồng nghĩa camera đã có hình.',
  'cameraSource.host': 'Máy xử lý camera',
  'cameraSource.offline': 'chưa khả dụng',
  'cameraSource.chooseHost': 'Chọn máy xử lý camera',
  'cameraSource.connectionDetailsToggle': 'Chi tiết kết nối',
  'cameraSource.connectionDetailsNeeded': 'Cần chọn',
  'cameraSource.technicalHostId': 'Mã kết nối: {{id}}',
  'cameraSource.technicalRevision': 'Phiên bản nguồn {{revision}}',
  'cameraSource.multipleHostsPrompt':
    'Công trường có nhiều máy xử lý camera khả dụng. Hãy chọn một máy trong Chi tiết kết nối trước khi kiểm tra camera này.',
  'cameraSource.chooseConnectionAction': 'Chọn kết nối',
  'cameraSource.hostHelpToggle': 'Thiết bị được đọc ở đâu?',
  'cameraSource.hostHelp':
    'Máy xử lý camera là máy chạy SmartSite để xử lý camera được kết nối và cần duy trì trực tuyến. Webcam USB và tệp video được đọc trên máy này, không phải trên mọi thiết bị mở website.',
  'cameraSource.WEBCAM': 'Camera USB tại công trường',
  'cameraSource.WEBCAMHelp': 'Cắm vào máy xử lý tại điểm lắp đặt, không phải trình duyệt này.',
  'cameraSource.RTSP': 'Camera IP / RTSP',
  'cameraSource.RTSPHelp': 'Luồng mạng qua đường dẫn RTSP và tài khoản riêng.',
  'cameraSource.VIDEO': 'Video đã ghi',
  'cameraSource.VIDEOHelp': 'Chạy thử phát lại video mẫu, không phát trực tiếp.',
  'cameraSource.BROWSER': 'Camera laptop / USB trên máy này',
  'cameraSource.BROWSERHelp': 'Webcam trình duyệt hiện không khả dụng cho camera này.',
  'cameraSource.BROWSERFeatureDisabledHelp': 'Tính năng webcam trình duyệt đang tắt trên máy chủ.',
  'cameraSource.BROWSERBoundPhysicalHelp':
    'Camera này đang gắn nguồn IP/RTSP hoặc camera USB tại công trường.',
  'cameraSource.BROWSERStaticPreviewHelp': 'Camera này đang dùng nguồn xem trước riêng.',
  'cameraSource.BROWSERStatusErrorHelp':
    'Chưa kiểm tra được trạng thái webcam trình duyệt lúc này.',
  'cameraSource.BROWSERAccessDeniedHelp':
    'Phiên hiện tại chưa có quyền kiểm tra trạng thái webcam trình duyệt.',
  'cameraSource.BROWSERReadyHelp': 'Camera tích hợp hoặc USB cắm vào máy đang mở trang này.',
  'cameraSource.browserUplinkScope':
    'Bấm Bắt đầu phát và cho phép truy cập camera. Sau đó chọn camera laptop hoặc USB trong danh sách. Giữ tab này mở khi giám sát.',
  'cameraSource.browserLocalCameraLabel': 'Camera trên máy này',
  'cameraSource.browserDefaultCameraOption': 'Camera mặc định',
  'cameraSource.browserStartAction': 'Bắt đầu phát từ trình duyệt',
  'cameraSource.browserStarting': 'Đang mở webcam trình duyệt…',
  'cameraSource.browserStopAction': 'Dừng phát',
  'cameraSource.browserInactiveNotice':
    'Camera đang tắt — hãy bật camera trong cài đặt trước khi phát từ trình duyệt này.',
  'cameraSource.browserLeaseHeldHeading': 'Camera này đang được phát từ phiên khác',
  'cameraSource.browserLeaseHeldBody':
    'Hãy dừng luồng đang phát ở phiên kia hoặc chờ phiên đó hết hạn trước khi bắt đầu tại đây.',
  'cameraSource.browserViewDimensionsChangedHeading': 'Kích thước khung hình camera đã thay đổi',
  'cameraSource.browserViewDimensionsChangedBody':
    'Camera trình duyệt đang gửi khung hình có tỷ lệ khác với ảnh tham chiếu giám sát đã lưu, nên luồng đã dừng và góc nhìn cũ đã được đóng. Bước 1: bấm Bắt đầu phát từ trình duyệt lại. Bước 2: khi luồng xem trước đang chạy, mở phần ảnh tham chiếu và vùng giám sát để lấy ảnh tham chiếu mới và xác nhận lại các vùng đang bật.',
  'cameraSource.browserViewDimensionsChangedAction':
    'Cập nhật ảnh tham chiếu & vùng giám sát (phát lại trước)',
  'cameraSource.browserPreviewCaption': 'Hình từ trình duyệt cho {{camera}}',
  'cameraSource.browserTelemetry': 'Đã gửi #{{sent}} · Bỏ qua {{dropped}}',
  'cameraSource.browserHonestNote':
    'Giữ tab này mở để duy trì nguồn hình. Đang gửi khung hình lên máy chủ chưa tự chứng minh AI đang nhận diện hay cấu hình đã áp dụng.',
  'cameraSource.browserStoppedNotice': 'Đã dừng phát từ trình duyệt và giải phóng webcam trên máy.',
  'cameraSource.browserErrUnsupported':
    'Trình duyệt hiện chưa hỗ trợ mở webcam tại đây. Hãy mở SmartSite bằng HTTPS hoặc localhost.',
  'cameraSource.browserErrPermissionDenied':
    'Trình duyệt chưa được cấp quyền camera. Hãy cho phép truy cập webcam rồi thử lại.',
  'cameraSource.browserErrNotFound':
    'Không tìm thấy webcam đã chọn trên máy này. Hãy kết nối camera hoặc chọn webcam khác.',
  'cameraSource.browserErrDeviceBusy':
    'Không mở được webcam trình duyệt. Hãy đóng ứng dụng khác đang dùng camera rồi thử lại.',
  'cameraSource.browserErrTrackEnded':
    'Webcam trình duyệt đã ngắt kết nối. Hãy kiểm tra lại camera rồi bắt đầu lại.',
  'cameraSource.browserErrLeaseExpired':
    'Phiên gửi hình từ trình duyệt đã hết hạn. Hãy bắt đầu phát lại.',
  'cameraSource.browserErrFrameTooLarge':
    'Khung hình vượt giới hạn dung lượng cho phép của máy chủ. Hãy thử lại.',
  'cameraSource.browserErrRateLimited':
    'Tốc độ gửi khung hình tạm bị giới hạn; hệ thống sẽ tự thử ở nhịp tiếp theo.',
  'cameraSource.browserErrUploadFailed':
    'Không gửi được khung hình từ trình duyệt. Kiểm tra kết nối mạng rồi thử lại.',
  'cameraSource.stage2BrowserUploading': 'Đang gửi hình từ trình duyệt (khung #{{count}})',
  'cameraSource.webcamScope':
    'Chọn camera USB đã đăng ký tại công trường. Webcam trên máy này có mục riêng.',
  'cameraSource.videoScope':
    'Tùy chọn kiểm tra phụ · Chỉ phát lại video mẫu có sẵn trên máy xử lý — không bật giám sát trực tiếp và chưa hỗ trợ tải tệp lên tại đây.',
  'cameraSource.browserUnavailableHeading': 'Webcam trình duyệt hiện không khả dụng cho camera này',
  'cameraSource.browserUnavailable':
    'Máy chủ chưa cung cấp lý do cụ thể — tính năng này có thể đang tắt trên máy chủ hoặc camera này đã gắn với nguồn video khác. Trang sẽ không xin quyền camera hay tự thay bằng camera USB (như webcam0) của máy xử lý tại công trường — không phải máy bạn đang xem trang này. Hãy quản lý nguồn IP/RTSP hoặc camera USB hiện có, hoặc đăng ký một camera riêng cho trình duyệt.',
  'cameraSource.browserFeatureDisabledHeading':
    'Tính năng gửi webcam từ trình duyệt đang tắt trên máy chủ',
  'cameraSource.browserFeatureDisabledBody':
    'Tính năng gửi webcam từ trình duyệt hiện đang tắt trong cấu hình máy chủ, nên trang sẽ không xin quyền camera hay tự thay bằng camera USB (như webcam0) của máy xử lý tại công trường — không phải máy bạn đang xem trang này. Hãy chọn Camera USB tại công trường hoặc Camera IP / RTSP.',
  'cameraSource.browserPhysicalBoundHeading': 'Camera này đang kết nối với nguồn hình khác',
  'cameraSource.browserPhysicalBoundBody':
    'Camera này đang kết nối với nguồn vật lý (IP/RTSP hoặc camera USB tại công trường), nên chế độ phát từ webcam trình duyệt đang được khóa để giữ nguyên nguồn hiện tại. Hãy tiếp tục quản lý ở mục Camera IP / RTSP hoặc Camera USB tại công trường, hoặc đăng ký một camera riêng nếu muốn phát từ laptop/USB trên máy này.',
  'cameraSource.viewPhysicalSourceAction': 'Xem mục Camera IP / RTSP',
  'cameraSource.viewSiteWebcamSourceAction': 'Xem mục Camera USB tại công trường',
  'cameraSource.managePhysicalSourceAction': 'Quản lý nguồn camera đang kết nối',
  'cameraSource.browserStaticPreviewHeading': 'Camera này đang dùng nguồn xem trước riêng',
  'cameraSource.browserStaticPreviewBody':
    'Camera này đang sử dụng nguồn xem trước cố định thay vì tải lên từ webcam trình duyệt. Hãy đăng ký một camera riêng nếu muốn phát từ webcam laptop/USB.',
  'cameraSource.browserStatusErrorHeading': 'Không kiểm tra được trạng thái webcam trình duyệt',
  'cameraSource.browserStatusErrorBody':
    'Lỗi tạm thời từ máy chủ hoặc kết nối mạng khiến hệ thống chưa kiểm tra được trạng thái hỗ trợ webcam trình duyệt cho camera này. Đây chưa phải lỗi trình duyệt không hỗ trợ — hãy thử kiểm tra lại.',
  'cameraSource.retryBrowserStatus': 'Thử kiểm tra lại',
  'cameraSource.browserAccessDeniedHeading': 'Không đủ quyền kiểm tra webcam trình duyệt',
  'cameraSource.browserAccessDeniedBody':
    'Phiên đăng nhập hiện tại không có quyền kiểm tra trạng thái webcam trình duyệt cho camera này. Hãy làm mới phiên hoặc kiểm tra quyền công trường.',
  'cameraSource.device': 'Thiết bị',
  'cameraSource.chooseDevice': 'Chọn camera đang gắn',
  'cameraSource.video': 'Video',
  'cameraSource.chooseVideo': 'Chọn video mẫu',
  'cameraSource.endpoint': 'Địa chỉ RTSP',
  'cameraSource.username': 'Tài khoản camera',
  'cameraSource.password': 'Mật khẩu camera',
  'cameraSource.rtspValidationError':
    'Nhập rtsp:// hoặc rtsps:// với IP camera, cổng và đường dẫn luồng. Kết nối này hiện cần địa chỉ IP. Nhập tài khoản camera vào hai ô bên dưới.',
  'cameraSource.credentialHelp':
    'Máy xử lý cần thấy camera trong mạng LAN nội bộ (không từ cloud). Mật khẩu không lưu vào tên hay cảnh báo.',
  'cameraSource.test': 'Kiểm tra kết nối',
  'cameraSource.testing': 'Đang kiểm tra kết nối…',
  'cameraSource.cancel': 'Hủy kiểm tra',
  'cameraSource.refresh': 'Kiểm tra lại kết nối',
  'cameraSource.refreshing': 'Đang kiểm tra kết nối…',
  'cameraSource.loading': 'Đang kiểm tra kết nối camera…',
  'cameraSource.prerequisiteLabel': 'Điều kiện cần',
  'cameraSource.noHostsHeading': 'Công trường này chưa có kết nối xử lý camera',
  'cameraSource.noHosts':
    'Đăng ký camera chỉ lưu thông tin, chưa có luồng hình. Hãy liên hệ người vận hành để gán máy xử lý camera cho công trường rồi kiểm tra lại.',
  'cameraSource.hostFetchErrorHeading': 'Không kiểm tra được kết nối camera',
  'cameraSource.hostFetchError':
    'Hiện không kiểm tra được kết nối camera. Hãy thử lại hoặc kiểm tra mạng.',
  'cameraSource.retryHosts': 'Thử lại',
  'cameraSource.allHostsOfflineHeading': 'Chưa kết nối được camera này',
  'cameraSource.allHostsOffline':
    'Chưa có hình. Kiểm tra lại kết nối hoặc mở Chi tiết kỹ thuật. Hồ sơ camera vẫn được giữ.',
  'cameraSource.unboundHeading': 'Camera chưa được kết nối với nguồn hình',
  'cameraSource.unboundBody':
    'Camera mới chỉ lưu thông tin trên hệ thống và chưa được gán nguồn hình. Hãy liên hệ người vận hành để gán nguồn rồi kiểm tra lại.',
  'cameraSource.agentUnavailableHeading': 'Hiện chưa truy cập được dịch vụ xử lý camera',
  'cameraSource.agentUnavailableBody':
    'Chưa kết nối được camera. Kiểm tra mạng rồi thử lại trên camera này.',
  'cameraSource.browserAlternativeNote':
    'Nguồn RTSP, USB và video mẫu cần một máy xử lý đáng tin cậy truy cập được và đã được cấp phép cho camera này. Để phát ngay từ thiết bị trình duyệt này mà không cần gán máy xử lý, hãy chuyển sang Camera trên máy này.',
  'cameraSource.switchToBrowserCamera': 'Dùng camera trên máy này',
  'cameraSource.technicalDetailsToggle': 'Chi tiết kỹ thuật',
  'cameraSource.reasonShort.CAMERA_UNBOUND': 'chưa gán nguồn',
  'cameraSource.reasonShort.AGENT_UNAVAILABLE': 'chưa truy cập được',
  'cameraSource.reasonDetail.CAMERA_UNBOUND': 'CAMERA_UNBOUND · Chưa gán nguồn hình cho camera',
  'cameraSource.reasonDetail.AGENT_UNAVAILABLE':
    'AGENT_UNAVAILABLE · Chưa truy cập được dịch vụ xử lý camera',
  'cameraSource.reasonDetail.UNKNOWN': 'Chưa khả dụng (chưa rõ lý do)',
  'cameraSource.unboundSelected':
    'Camera chưa được kết nối với nguồn hình trên kết nối đã chọn. Hãy liên hệ người vận hành để gán nguồn rồi kiểm tra lại.',
  'cameraSource.agentUnavailableSelected':
    'Máy xử lý chưa nhận được hình. Hãy thử lại trên camera này.',
  'cameraSource.testOnlyNote':
    'Kết nối hiện tại chỉ hỗ trợ kiểm tra (chưa kích hoạt giám sát trực tiếp tại đây).',
  'cameraSource.emptyWebcams':
    'Chưa thấy camera USB trên máy xử lý đang kết nối. Hãy cắm camera USB vào máy đó hoặc chuyển sang Camera IP / RTSP.',
  'cameraSource.emptyVideos': 'Chưa có video mẫu khả dụng trên máy xử lý đang kết nối.',
  'cameraSource.inactiveBadge': 'Đang tắt · Chỉ kiểm tra',
  'cameraSource.inactiveBadgeBlocked': 'Đang tắt',
  'cameraSource.inactivePrepNotice':
    'Camera đang tắt — bạn vẫn kiểm tra kết nối được, sau đó bật trong cài đặt để kích hoạt giám sát trực tiếp.',
  'cameraSource.inactiveBlockedNotice':
    'Camera đang tắt — chỉ bật camera chưa có hình cho tới khi camera này có kết nối khả dụng.',
  'cameraSource.inactiveEnableToActivate':
    'Kiểm tra kết nối đã lấy được ảnh xem trước, nhưng camera đang Tắt trong cấu hình. Hãy bật camera trong cài đặt trước khi kích hoạt nguồn trực tiếp.',
  'cameraSource.unavailable':
    'Chưa kết nối được camera này qua máy xử lý camera đã chọn. Camera có thể chưa được gán kết nối hoặc chưa liên lạc được. Hãy kiểm tra lại hoặc rà soát phần gán kết nối camera.',
  'cameraSource.unsupported': 'Loại nguồn này chưa được bật trên kết nối đã chọn.',
  'cameraSource.error':
    'Không thử được nguồn hình. Kiểm tra thiết bị đã chọn, địa chỉ mạng và thông tin đăng nhập camera.',
  'cameraSource.busy':
    'Máy xử lý đang bận hoặc đã hết chỗ cho camera. Chờ lượt kiểm tra kết thúc hoặc kiểm tra lại máy được gán cho camera.',
  'cameraSource.rtspRejected':
    'Địa chỉ RTSP chưa được chấp nhận. Kiểm tra cổng, đường dẫn luồng và địa chỉ được phép trên máy xử lý.',
  'cameraSource.rtspTimeout':
    'Kiểm tra kết nối quá thời gian chờ. Kiểm tra xem máy xử lý có kết nối được đến IP và cổng RTSP của camera rồi thử lại.',
  'cameraSource.probeUnavailable':
    'Chưa liên lạc được với máy xử lý. Kiểm tra kết nối rồi thử lại.',
  'cameraSource.forbidden':
    'Phiên hiện tại không còn quyền thiết lập camera tại công trường này. Cập nhật lại phiên trước khi tiếp tục.',
  'cameraSource.preview': 'Ảnh kiểm tra từ {{camera}}',
  'cameraSource.tested': 'Kiểm tra kết nối thành công',
  'cameraSource.notApplied':
    'Đã lấy được ảnh kiểm tra. Lượt thử này chưa áp dụng thay đổi nguồn hay bật giám sát; cấu hình đang chạy được giữ nguyên.',
  'cameraSource.replay': 'VIDEO ĐÃ GHI · PHÁT LẠI',
  'cameraSource.live': 'NGUỒN TRỰC TIẾP',
  'cameraSource.expired': 'Kết quả kiểm tra đã hết hạn. Hãy kiểm tra lại nguồn trước khi áp dụng.',
  'cameraSource.next':
    'Sau khi nối nguồn, bạn có thể xem trực tiếp ngay — vẽ vùng quan sát và chọn yêu cầu PPE là các bước tùy chọn có thể thực hiện sau bất cứ lúc nào.',
  'cameraSource.stagesLabel': 'Các bước kết nối và kích hoạt nguồn',
  'cameraSource.stage1Label': '1 · Camera đã đăng ký',
  'cameraSource.stage1Done': '{{name}} (siêu dữ liệu v{{version}})',
  'cameraSource.stage1MetaOnly': 'Đăng ký tên chưa mở luồng hình hay giám sát.',
  'cameraSource.stage2Label': '2 · Kiểm tra kết nối',
  'cameraSource.stage2Idle': 'Chưa kiểm tra nguồn',
  'cameraSource.stage2Pending': 'Đang kiểm tra kết nối luồng…',
  'cameraSource.stage2Error': 'Kiểm tra thất bại — nguồn cũ giữ nguyên',
  'cameraSource.stage2Expired': 'Biên nhận đã hết hạn — cần thử lại',
  'cameraSource.stage2Live': 'Ảnh LIVE hợp lệ (chưa lưu)',
  'cameraSource.stage2Replay': 'Ảnh PHÁT LẠI hợp lệ (chỉ xem thử)',
  'cameraSource.stage3Label': '3 · Cấu hình đã lưu',
  'cameraSource.stage3Value': 'Backend v{{version}}',
  'cameraSource.stage3Note': 'Quy tắc PPE & vùng mới chỉ lưu ở máy chủ.',
  'cameraSource.stage4Label': '4 · Trạng thái áp dụng',
  'cameraSource.stage4Running': 'Đã kích hoạt nguồn trực tiếp mới',
  'cameraSource.stage4Resumed': 'Đã gửi cấu hình v{{version}}',
  'cameraSource.stage4ReplayLocked': 'Video phát lại không bật giám sát trực tiếp',
  'cameraSource.stage4CheckBelow': 'Xem xác nhận trạng thái bên dưới',
  'cameraSource.replayNoLiveApply':
    'Video đã ghi chỉ được xác minh ở chế độ PHÁT LẠI để xem lại và không thể kích hoạt làm nguồn trực tiếp.',
  'cameraSource.liveExpiresIn': 'Biên nhận còn hiệu lực (~{{seconds}} giây)',
  'cameraSource.appliedConfirmedBadge': 'AI đã xác nhận',
  'cameraSource.appliedConfirmedNote':
    'Hệ thống xử lý đã xác nhận bản cấu hình v{{version}}. Chỉ cần áp dụng lại khi bạn lưu thay đổi mới về vùng hoặc PPE. Xác nhận này không tự chứng minh video trực tiếp hay độ chính xác nhận diện.',
  'cameraSource.resumeSentWaiting': 'Đã gửi · đang chờ AI',
  'cameraSource.refreshReceipt': 'Làm mới trạng thái AI',
  'cameraSource.cameraInactiveGuidance':
    'Camera đang tắt trong cấu hình. Hãy bật camera trong cài đặt trước khi áp dụng.',
  'cameraSource.viewRecoveryGuidance':
    'Mở vùng quan sát để lấy ảnh mới và xác nhận lại vùng. Nếu không có hình, hãy kiểm tra kết nối camera.',
  'cameraSource.rejectedConfigGuidance':
    'Hệ thống xử lý chưa áp dụng được bản v{{version}}. Hãy kiểm tra lại vùng quan sát, chính sách PPE hoặc kết nối camera, sau đó lưu thay đổi trước khi áp dụng lại.',
  'cameraSource.rejectedSessionGuidance':
    'Phiên AI cho bản v{{version}} tạm gián đoạn; cấu hình đã lưu vẫn được giữ. Kiểm tra kết nối camera hoặc áp dụng lại cấu hình — video trực tiếp tách riêng với phân tích AI.',
  'cameraSource.hostUnavailableKeepRecord':
    'Giữ nguyên hồ sơ camera này rồi thử lại. Video trực tiếp và áp dụng quy tắc AI được kiểm tra riêng.',
};
registerFeatureCatalog({ en, vi });
