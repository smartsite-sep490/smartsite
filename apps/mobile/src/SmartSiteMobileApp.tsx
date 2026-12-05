import React, { useEffect, useState } from 'react';
import { View, Text, Image, ActivityIndicator, BackHandler } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AuthProvider, API_URL, useAuth, useCurrentUser } from './features/auth/auth-context';
import { LoginScreen } from './screens/auth/LoginScreen';
import { SplashScreen } from './screens/splash/SplashScreen';
import { ScreenHeader } from './components/common/ScreenHeader';
import { BottomTabBar, type WorkerTab, type ContractorTab } from './components/common/BottomTabBar';
import { Body, Button, Card, Choice, ErrorNotice, Hint, Page, palette } from './features/shared/ui';
import { allPages } from './features/shared/data';
import {
  WorkspaceProvider,
  useWorkspace,
  type MobileScope,
} from './features/workspace/workspace-context';
import { HomeScreen, ProfileScreen } from './features/workspace/home-profile';
import { ScheduleScreen, ShiftRequestsScreen } from './features/scheduling/scheduling-screens';
import { AttendanceScreen } from './features/attendance/attendance-screens';
import { WorkforceScreen } from './features/contractor/workforce-screen';
import { TeamsScreen } from './features/contractor/teams-screen';
import type { ContractorTeamResponse } from '@smartsite/api-client';
import { AccessScreen } from './features/access/access-screen';
import { AssignedWorkScreen } from './features/assigned-work/assigned-work-screen';
import { QrScreen, NotificationsScreen } from './features/workspace/qr-notifications';
import { useTranslation, initSavedLanguage } from './i18n';
import { localizeMessage } from './i18n/messages';
import { MobileLayoutProvider } from './features/shared/mobile-layout';
import { MobilePushProvider } from './features/workspace/mobile-push';
import { LogoutConfirmation } from './features/auth/logout-confirmation';
import { RequestFeedbackProvider } from './features/shared/request-feedback';
import smartsiteAppIcon from './assets/smartsite-app-icon-white.png';

export type UserRole = 'worker' | 'contractor';
export type MobileRoute =
  | 'home'
  | 'schedule'
  | 'attendance'
  | 'profile'
  | 'requests'
  | 'workforce'
  | 'teams'
  | 'access'
  | 'assigned'
  | 'qr'
  | 'notifications';

export type NavigationTarget = {
  route: MobileRoute;
  id?: string;
  kind?: string;
  workDate?: string;
  requestView?: 'INCOMING';
  actionId?: string;
};

function WorkspaceApp({ onScopeChange }: { onScopeChange: () => void }) {
  const { t } = useTranslation();
  const { scope, client, token, queryKey, canSwitchScope } = useWorkspace();
  const [navigation, setNavigation] = useState<NavigationTarget>({ route: 'home' });
  const [selectedTeam, setSelectedTeam] = useState<ContractorTeamResponse | null>(null);
  const navigate = (target: NavigationTarget) => {
    if (target.route !== 'teams') setSelectedTeam(null);
    setNavigation(target);
  };
  const back = () => {
    if (navigation.route === 'teams' && selectedTeam) {
      setSelectedTeam(null);
      return;
    }
    setSelectedTeam(null);
    navigate({ route: 'home' });
  };

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (navigation.route === 'teams' && selectedTeam) {
        setSelectedTeam(null);
        return true;
      }
      if (navigation.route === 'home') return false;
      setSelectedTeam(null);
      navigate({ route: 'home' });
      return true;
    });
    return () => sub.remove();
  }, [navigation.route, selectedTeam]);

  const notices = useQuery({
    queryKey: [...queryKey, 'badge'],
    queryFn: () => client.listNotifications(token, { limit: 1, readStatus: 'UNREAD' }),
    refetchInterval: 30000,
  });

  const { route } = navigation;
  const contractor = scope.role === 'contractor';

  const pendingRequests = useQuery({
    queryKey: [...queryKey, 'contractor-pending-badge'],
    queryFn: () =>
      client.listShiftRequests(token, scope.siteId, {
        view: 'REVIEW',
        limit: 1,
      }),
    enabled: contractor,
    refetchInterval: 30000,
  });

  const main =
    route === 'home' ||
    route === 'schedule' ||
    route === 'profile' ||
    route === (contractor ? 'workforce' : 'attendance') ||
    route === 'requests';

  return (
    <MobilePushProvider onOpenNotifications={() => navigate({ route: 'notifications' })}>
      <RequestFeedbackProvider
        onViewRequests={() =>
          navigate({ route: 'requests', ...(contractor ? { kind: 'TIME' } : {}) })
        }
      >
        <MobileLayoutProvider
          compact={
            contractor &&
            ['workforce', 'schedule', 'requests', 'teams', 'access', 'assigned'].includes(route)
          }
        >
          <View style={{ flex: 1, backgroundColor: palette.bg }}>
            <StatusBar style="dark" />
            {/* Top Header */}
            {route !== 'profile' && route !== 'assigned' && (
              <ScreenHeader
                mode={main ? 'root' : 'detail'}
                title={
                  !main
                    ? route === 'teams'
                      ? selectedTeam
                        ? t('teams.details')
                        : t('teams.title')
                      : route === 'access'
                        ? t('access.title')
                        : route === 'qr'
                          ? t('qr.title')
                          : route === 'notifications'
                            ? t('notifications.title')
                            : undefined
                    : undefined
                }
                siteName={scope.siteName}
                scopeLabel={contractor ? scope.contractorName : t('scope.workerRole')}
                avatarRole={scope.role}
                showAvatar={contractor && route !== 'home'}
                showTagline={!contractor}
                unreadCount={notices.data?.unreadCount ?? 0}
                onBack={!main ? back : undefined}
                onScopeChange={contractor && !canSwitchScope ? undefined : onScopeChange}
                onNotificationPress={() => navigate({ route: 'notifications' })}
                onAvatarPress={() => navigate({ route: 'profile' })}
              />
            )}

            <SafeAreaView
              edges={main ? ['left', 'right'] : ['left', 'right', 'bottom']}
              style={{ flex: 1 }}
              key={`${route}:${navigation.id ?? ''}:${navigation.kind ?? ''}:${navigation.requestView ?? ''}`}
            >
              {route === 'home' && <HomeScreen navigate={navigate} />}
              {route === 'profile' && (
                <MobileLayoutProvider compact={false}>
                  <ProfileScreen
                    onScopeChange={onScopeChange}
                    initialDocuments={navigation.kind === 'documents'}
                  />
                </MobileLayoutProvider>
              )}
              {route === 'schedule' && <ScheduleScreen initialDate={navigation.workDate} />}
              {route === 'attendance' && (
                <AttendanceScreen initialDayId={navigation.id} onBack={main ? undefined : back} />
              )}
              {route === 'requests' && (
                <ShiftRequestsScreen
                  initialId={navigation.id}
                  initialKind={navigation.kind}
                  initialView={navigation.requestView}
                  onBack={main ? undefined : back}
                />
              )}
              {route === 'workforce' && contractor && (
                <WorkforceScreen
                  initialWorkerId={navigation.id}
                  initialOnboarding={navigation.kind === 'onboarding'}
                />
              )}
              {route === 'teams' && contractor && (
                <TeamsScreen selectedTeam={selectedTeam} onSelectTeam={setSelectedTeam} />
              )}
              {route === 'access' && <AccessScreen onBack={back} embedded={contractor} />}
              {route === 'assigned' && contractor && (
                <AssignedWorkScreen
                  initialId={navigation.id}
                  initialKind={navigation.kind}
                  initialActionId={navigation.actionId}
                  onBack={back}
                />
              )}
              {route === 'qr' && !contractor && <QrScreen onBack={back} />}
              {route === 'notifications' && (
                <NotificationsScreen navigate={navigate} onBack={back} />
              )}
            </SafeAreaView>

            {main && (
              <BottomTabBar
                role={scope.role}
                activeTab={route}
                pendingRequestsCount={contractor ? (pendingRequests.data?.pendingCount ?? 0) : 0}
                onSelectTab={(tab: WorkerTab | ContractorTab) => navigate({ route: tab })}
              />
            )}
          </View>
        </MobileLayoutProvider>
      </RequestFeedbackProvider>
    </MobilePushProvider>
  );
}

function AccountWelcomeScreen() {
  const { t } = useTranslation();

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#041D2E' }}>
      <StatusBar style="light" />
      <View
        accessibilityLiveRegion="polite"
        style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 }}
      >
        <View
          style={{
            width: 92,
            height: 92,
            borderRadius: 26,
            padding: 8,
            backgroundColor: '#FFFFFF',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 24,
            shadowColor: '#F66B17',
            shadowOffset: { width: 0, height: 10 },
            shadowOpacity: 0.3,
            shadowRadius: 22,
            elevation: 10,
          }}
        >
          <Image source={smartsiteAppIcon} style={{ width: 76, height: 76 }} resizeMode="contain" />
        </View>
        <Text style={{ color: '#FFFFFF', fontSize: 30, fontWeight: '900', letterSpacing: -0.5 }}>
          Smart<Text style={{ color: '#F66B17' }}>Site</Text>
        </Text>
        <Text
          accessibilityRole="header"
          style={{ color: '#FFFFFF', fontSize: 18, fontWeight: '700', marginTop: 30 }}
        >
          {t('scope.welcomeTitle')}
        </Text>
        <Text style={{ color: '#CBD5E1', fontSize: 14, marginTop: 10, textAlign: 'center' }}>
          {t('scope.preparingWorkspace')}
        </Text>
        <ActivityIndicator
          accessibilityLabel={t('scope.preparingWorkspace')}
          color="#F66B17"
          size="small"
          style={{ marginTop: 28 }}
        />
      </View>
    </SafeAreaView>
  );
}

function ScopePicker() {
  const { t } = useTranslation();
  const auth = useAuth(),
    profile = useCurrentUser();
  const [choice, setChoice] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [showLogout, setShowLogout] = useState(false);

  const sites = useQuery({
    queryKey: ['mobile', 'sites', auth.epoch],
    queryFn: ({ signal }) =>
      allPages((page) => auth.client.listSites(auth.token, page, { signal }), signal),
    enabled: !!profile.data,
  });

  const isRep = profile.data?.roleAssignments.some((r) => r.role === 'CONTRACTOR_REPRESENTATIVE');

  const scopes = useQuery({
    queryKey: ['mobile', 'contractor-scopes', auth.epoch],
    queryFn: () => auth.client.contractorDashboardScopes(auth.token),
    enabled: !!isRep,
  });

  if (profile.isError || sites.isError || (isRep && scopes.isError))
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: palette.bg }}>
        <Page title={t('scope.failedToLoad')}>
          <ErrorNotice error={profile.error ?? sites.error ?? scopes.error} />
          <Button
            label={t('common.retry')}
            onPress={() => {
              void profile.refetch();
              void sites.refetch();
              if (isRep) void scopes.refetch();
            }}
          />
          <Button secondary label={t('common.logout')} onPress={() => setShowLogout(true)} />
          {showLogout && <LogoutConfirmation onClose={() => setShowLogout(false)} />}
        </Page>
      </SafeAreaView>
    );

  if (profile.isPending || sites.isPending || (isRep && scopes.isPending))
    return <AccountWelcomeScreen />;

  const user = profile.data;
  if (!user) return null;

  const options: MobileScope[] = [
    ...user.roleAssignments
      .filter((r) => r.role === 'WORKER' && r.siteId)
      .flatMap((r) => {
        const site = sites.data?.find((s) => s.id === r.siteId);
        return site
          ? [
              {
                role: 'worker' as const,
                siteId: site.id,
                siteName: site.name,
                contractorId: '',
                contractorName: '',
              },
            ]
          : [];
      }),
    ...(scopes.data?.items ?? [])
      .filter((s) =>
        user.roleAssignments.some(
          (r) => r.role === 'CONTRACTOR_REPRESENTATIVE' && r.siteId === s.siteId,
        ),
      )
      .map((s) => ({
        role: 'contractor' as const,
        siteId: s.siteId,
        siteName: s.siteName,
        contractorId: s.contractorId,
        contractorName: s.contractorName,
      })),
  ];

  const key = (s: MobileScope) => `${s.role}:${s.siteId}:${s.contractorId}`;
  const selected =
    options.find((s) => key(s) === choice) ?? (options.length === 1 ? options[0] : undefined);

  if (selected && !choosing)
    return (
      <WorkspaceProvider
        key={`${auth.epoch}:${key(selected)}`}
        scope={selected}
        user={user}
        onScopeChange={() => setChoosing(true)}
        canSwitchScope={options.length > 1}
      >
        <WorkspaceApp onScopeChange={() => setChoosing(true)} />
      </WorkspaceProvider>
    );

  return (
    <SafeAreaView style={{ flex: 1 }}>
      <Page title={t('scope.welcome', { name: user.displayName })}>
        <Card>
          <Body>{t('scope.chooseSiteAndRole')}</Body>
          {!options.length ? (
            <Hint>{t('scope.noActiveScope')}</Hint>
          ) : (
            <Choice
              label={t('scope.workScope')}
              value={choice}
              options={options.map((s) => ({
                value: key(s),
                label: `${s.siteName} · ${s.role === 'worker' ? t('scope.workerRole') : s.contractorName}`,
              }))}
              onChange={setChoice}
            />
          )}
          <Button
            label={t('common.continue')}
            disabled={!selected}
            onPress={() => setChoosing(false)}
          />
        </Card>
        <Button secondary label={t('common.logout')} onPress={() => setShowLogout(true)} />
        {showLogout && <LogoutConfirmation onClose={() => setShowLogout(false)} />}
      </Page>
    </SafeAreaView>
  );
}

function AuthenticatedApp() {
  const { t } = useTranslation();
  const { session, response, expired, notice } = useAuth();
  const [splash, setSplash] = useState(true);

  useEffect(() => {
    void initSavedLanguage();
  }, []);

  const restore = useQuery({
    queryKey: ['mobile-restore'],
    queryFn: () => session.restore({ timeoutMs: 5000 }),
    enabled: !!API_URL,
    retry: false,
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  });

  const login = useMutation({
    mutationFn: ({ username, password }: { username: string; password: string }) =>
      session.login(username, password),
  });

  if (splash)
    return (
      <SplashScreen
        onFinish={() => setSplash(false)}
        ready={!API_URL || !restore.isPending}
      />
    );

  if (!API_URL)
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: palette.bg }}>
        <Page title={t('auth.notConfigured')}>
          <Hint>{t('auth.configHint')}</Hint>
        </Page>
      </SafeAreaView>
    );

  if (response) return <ScopePicker />;

  return (
    <LoginScreen
      pending={login.isPending}
      error={login.error}
      expired={expired}
      notice={notice ? localizeMessage(notice) : null}
      onLogin={(username, password) => login.mutate({ username, password })}
    />
  );
}

export function SmartSiteMobileApp() {
  return (
    <AuthProvider>
      <AuthenticatedApp />
    </AuthProvider>
  );
}
