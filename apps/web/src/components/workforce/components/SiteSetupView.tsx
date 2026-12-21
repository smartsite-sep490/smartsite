import { notifyWorkflowSuccess, notifyWorkflowFailure } from '../../ui/form-feedback';
import { localizedError } from '../../../i18n/messages';
import { translate as tr } from '../../../i18n';
import { useTranslation } from 'react-i18next';
import { SiteZoneSetup } from './SiteZoneSetup';
import { ContractorZoneSetup } from './ContractorZoneSetup';
import { ManagerContractorDetails } from '../../dashboard/ManagerContractorDetails';
import React, { useState, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useManagementClient, useAuth, useCurrentUser } from '../../../features/auth/auth-session';
import {
  IconPlus,
  IconAlertCircle,
  IconLoader,
  IconRefreshCw,
  IconShield,
  IconUser,
  IconKey,
  IconX,
  IconUsers,
} from '../../icons';
import { SmartDatePicker, SmartInput, SmartSelect, toast } from '../../ui';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { participationDates } from './participation-dates';
import {
  addSiteManagerAssignment,
  getAssignableRepresentatives,
  getAssignableSiteManagers,
  getSiteManagers,
} from '../utils/site-setup-helpers';
import { SiteContractorDirectory } from './SiteContractorDirectory';
import { SiteGatesPanel } from './SiteGatesPanel';
import { loadAllPages } from '../load-all-pages';

interface SiteSetupViewProps {
  apiUrl: string;
}

type SetupTab = 'contractors' | 'representatives' | 'zones' | 'zone-assignments' | 'gates';

function requestedSite(params: URLSearchParams) {
  const values = params.getAll('siteId');
  // Only an omitted parameter permits automatic selection.
  if (values.length === 0) return null;
  return values.length === 1 ? values[0]! : '';
}

function useSiteScope(apiUrl: string, selectedSiteId: string | null) {
  const { accessToken } = useAuth();
  const { data: currentUser } = useCurrentUser(apiUrl);
  const client = useManagementClient(apiUrl);

  const isAdmin =
    currentUser?.roleAssignments.some((r) => r.role === 'ADMIN' && r.siteId === null) ?? false;

  const hasManagerRole =
    currentUser?.roleAssignments.some((r) => r.role === 'SITE_MANAGER' && r.siteId !== null) ??
    false;
  const canSetup = isAdmin || hasManagerRole;

  const sitesQuery = useQuery({
    queryKey: ['site-setup', apiUrl, currentUser?.id, 'sites'],
    queryFn: ({ signal }) =>
      loadAllPages((options) => client.listSites(accessToken!, options), signal),
    enabled: Boolean(accessToken && canSetup),
  });

  // TanStack retains the last successful directory after a failed refetch.
  // Drop its scope so an open editor cannot submit against stale access.
  const directory = sitesQuery.isSuccess ? sitesQuery.data : undefined;
  const sites = useMemo(
    () =>
      (directory?.items ?? []).filter(
        (site) =>
          isAdmin ||
          currentUser?.roleAssignments.some(
            (r) => r.role === 'SITE_MANAGER' && r.siteId === site.id,
          ),
      ),
    [directory, isAdmin, currentUser],
  );
  const setupKey = ['site-setup', apiUrl, currentUser?.id];

  // Auto-select first site if none selected
  const selectedSite = useMemo(() => {
    if (selectedSiteId !== null) {
      const found = sites.find((s) => s.id === selectedSiteId);
      return found ?? null;
    }
    return sites[0] ?? null;
  }, [sites, selectedSiteId]);

  const activeSiteId = selectedSite?.id ?? null;
  const isManager =
    currentUser?.roleAssignments.some(
      (r) => r.role === 'SITE_MANAGER' && r.siteId === activeSiteId,
    ) ?? false;

  return {
    currentUser,
    accessToken,
    client,
    isAdmin,
    isManager,
    canSetup,
    sitesQuery,
    sites,
    setupKey,
    selectedSite,
    activeSiteId,
  };
}

export function SiteSetupView({ apiUrl }: SiteSetupViewProps) {
  const [params, setParams] = useSearchParams();
  const selectedSiteId = requestedSite(params);
  const scope = useSiteScope(apiUrl, selectedSiteId);
  const [activeTab, setActiveTab] = useState<SetupTab>('contractors');

  // Keep the tab, but never carry a draft or open action into a different Site.
  return (
    <SiteWorkspace
      key={JSON.stringify([
        scope.currentUser?.id,
        scope.activeSiteId,
        scope.sitesQuery.isError,
        scope.isAdmin,
        scope.isManager,
      ])}
      scope={scope}
      apiUrl={apiUrl}
      selectedSiteId={selectedSiteId}
      setSelectedSiteId={(id) => {
        const next = new URLSearchParams(params);
        next.set('siteId', id);
        setParams(next);
      }}
      activeTab={activeTab}
      setActiveTab={setActiveTab}
    />
  );
}

function SiteWorkspace({
  scope,
  apiUrl,
  selectedSiteId,
  setSelectedSiteId,
  activeTab,
  setActiveTab,
}: SiteSetupViewProps & {
  scope: ReturnType<typeof useSiteScope>;
  selectedSiteId: string | null;
  setSelectedSiteId: (id: string) => void;
  activeTab: SetupTab;
  setActiveTab: (tab: SetupTab) => void;
}) {
  useTranslation();

  const queryClient = useQueryClient();
  const {
    currentUser,
    accessToken,
    client,
    isAdmin,
    isManager,
    canSetup,
    sitesQuery,
    sites,
    setupKey,
    selectedSite,
    activeSiteId,
  } = scope;

  // Navigation & Selection state
  const [detailContractor, setDetailContractor] = useState<{
    siteId: string;
    contractorId: string;
  } | null>(null);
  // Modal open states
  const [showCreateSiteModal, setShowCreateSiteModal] = useState(false);
  const [showCreateRepModal, setShowCreateRepModal] = useState(false);
  const [showAssignRepModal, setShowAssignRepModal] = useState(false);
  const [showAssignManagerModal, setShowAssignManagerModal] = useState(false);
  const [showCreateManagerModal, setShowCreateManagerModal] = useState(false);
  const [preselectedContractorId, setPreselectedContractorId] = useState<string>('');
  const [assignRepContractorId, setAssignRepContractorId] = useState('');
  const [selectedManagerId, setSelectedManagerId] = useState('');

  // Site Form State
  const [siteName, setSiteName] = useState('');
  const [siteCode, setSiteCode] = useState('');
  const [siteError, setSiteError] = useState<string | null>(null);

  const [renameSite, setRenameSite] = useState<{ id: string; name: string } | null>(null);

  // Representative Form State
  const [repUsername, setRepUsername] = useState('');
  const [repDisplayName, setRepDisplayName] = useState('');
  const [repPassword, setRepPassword] = useState('');
  const [showRepPassword, setShowRepPassword] = useState(false);
  const [repContractorId, setRepContractorId] = useState('');
  const [repNewContractorName, setRepNewContractorName] = useState('');
  const [repStartDate, setRepStartDate] = useState(new Date().toLocaleDateString('en-CA'));
  const [repEndDate, setRepEndDate] = useState('');
  const [editProfile, setEditProfile] = useState<{
    kind: 'contractor' | 'representative';
    id: string;
    name: string;
    expectedName: string;
  } | null>(null);
  const [repError, setRepError] = useState<string | null>(null);
  const [existingRepId, setExistingRepId] = useState('');
  const [assignRepError, setAssignRepError] = useState<string | null>(null);
  const [managerError, setManagerError] = useState<string | null>(null);
  const [revokeManagerId, setRevokeManagerId] = useState<string | null>(null);
  const [managerUsername, setManagerUsername] = useState('');
  const [managerDisplayName, setManagerDisplayName] = useState('');
  const [managerPassword, setManagerPassword] = useState('');
  const [showManagerPassword, setShowManagerPassword] = useState(false);
  const [createManagerError, setCreateManagerError] = useState<string | null>(null);

  // ── Queries ─────────────────────────────────────────────────────────────────
  const contractorsQuery = useQuery({
    queryKey: [...setupKey, 'contractors', activeSiteId],
    queryFn: ({ signal }) =>
      loadAllPages(
        (options) => client.listContractors(accessToken!, activeSiteId!, options),
        signal,
      ),
    enabled: Boolean(accessToken && isManager && activeSiteId),
  });

  const contractors = useMemo(() => contractorsQuery.data?.items ?? [], [contractorsQuery.data]);

  const usersQuery = useQuery({
    queryKey: [...setupKey, 'users', isAdmin ? null : activeSiteId],
    queryFn: ({ signal }) =>
      loadAllPages(
        (options) =>
          isAdmin
            ? client.listUsers(accessToken!, options)
            : client.listSiteRepresentatives(accessToken!, activeSiteId!, options),
        signal,
      ),
    enabled: Boolean(accessToken && (isAdmin || (isManager && activeSiteId))),
  });

  const representativeAssignmentsQuery = useQuery({
    queryKey: [...setupKey, 'contractor-representative-assignments', activeSiteId],
    queryFn: ({ signal }) =>
      loadAllPages(
        (options) =>
          client.listContractorRepresentativeAssignments(accessToken!, activeSiteId!, options),
        signal,
      ),
    enabled: Boolean(accessToken && isManager && activeSiteId),
  });

  const allUsers = useMemo(() => usersQuery.data?.items ?? [], [usersQuery.data]);
  const representativeAssignments = useMemo(
    () => representativeAssignmentsQuery.data?.items ?? [],
    [representativeAssignmentsQuery.data],
  );

  // Filter representatives belonging to this site
  const siteRepresentatives = useMemo(() => {
    if (!activeSiteId) return [];
    return allUsers.filter((u) =>
      u.roleAssignments.some(
        (r) => r.role === 'CONTRACTOR_REPRESENTATIVE' && r.siteId === activeSiteId,
      ),
    );
  }, [allUsers, activeSiteId]);

  const siteManagers = useMemo(
    () =>
      activeSiteId
        ? getSiteManagers(isAdmin ? allUsers : currentUser ? [currentUser] : [], activeSiteId)
        : [],
    [allUsers, activeSiteId, isAdmin, currentUser],
  );

  const managersLoaded = usersQuery.isSuccess;

  const assignableSiteManagers = useMemo(
    () => (activeSiteId ? getAssignableSiteManagers(allUsers, activeSiteId) : []),
    [allUsers, activeSiteId],
  );

  const assignableRepresentatives = useMemo(
    () =>
      getAssignableRepresentatives(
        siteRepresentatives,
        representativeAssignments,
        assignRepContractorId,
      ),
    [siteRepresentatives, representativeAssignments, assignRepContractorId],
  );

  // ── Mutations ───────────────────────────────────────────────────────────────
  // A late create response must not navigate away from a different workspace.
  const mounted = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const createSiteMutation = useMutation({
    mutationFn: (input: { code: string; name: string }) => client.createSite(accessToken!, input),
    onSuccess: (newSite) => {
      setSiteError(null);
      notifyWorkflowSuccess(tr('admin_sites.created'));
      setSiteName('');
      setSiteCode('');
      setShowCreateSiteModal(false);
      queryClient.invalidateQueries({ queryKey: [...setupKey, 'sites'] });
      void queryClient.invalidateQueries({ queryKey: ['account-management', apiUrl] });
      if (mounted.current) setSelectedSiteId(newSite.id);
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const renameSiteMutation = useMutation({
    onError: (error) => notifyWorkflowFailure(error, true),
    mutationFn: (input: { id: string; name: string }) =>
      client.renameSite(accessToken!, input.id, input.name.trim()),
    onSuccess: () => {
      setRenameSite(null);
      notifyWorkflowSuccess(tr('admin_sites.renamed'));
      void queryClient.invalidateQueries({ queryKey: [...setupKey, 'sites'] });
      void queryClient.invalidateQueries({ queryKey: ['account-management', apiUrl] });
    },
  });

  const createRepresentativeMutation = useMutation({
    mutationFn: async (input: {
      username: string;
      displayName: string;
      temporaryPassword: string;
      contractorId: string;
    }) => {
      if (input.contractorId === '__new__')
        return client.createContractorRepresentative(accessToken!, activeSiteId!, {
          username: input.username,
          displayName: input.displayName,
          temporaryPassword: input.temporaryPassword,
          contractorName: repNewContractorName.trim(),
          ...participationDates(repStartDate, repEndDate),
        });
      return client.createSiteRepresentative(accessToken!, activeSiteId!, input.contractorId, {
        username: input.username,
        displayName: input.displayName,
        temporaryPassword: input.temporaryPassword,
      });
    },
    onSuccess: (user) => {
      setRepError(null);
      notifyWorkflowSuccess(tr('messages.9de22f131041', { value1: user.username }));
      setRepUsername('');
      setRepDisplayName('');
      setRepPassword('');
      setRepContractorId('');
      setShowCreateRepModal(false);
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes(activeSiteId!),
      });
      queryClient.invalidateQueries({ queryKey: [...setupKey, 'users'] });
      void queryClient.invalidateQueries({ queryKey: ['account-management', apiUrl] });
      queryClient.invalidateQueries({
        queryKey: [...setupKey, 'contractor-representative-assignments', activeSiteId],
      });
      queryClient.invalidateQueries({ queryKey: [...setupKey, 'contractors', activeSiteId] });
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const renameProfile = useMutation({
    onError: (error) => notifyWorkflowFailure(error, true),
    mutationFn: (profile: NonNullable<typeof editProfile>) =>
      profile.kind === 'contractor'
        ? client.renameContractor(accessToken!, activeSiteId!, profile.id, {
            name: profile.name.trim(),
            expectedName: profile.expectedName,
          })
        : client.renameSiteRepresentative(accessToken!, activeSiteId!, profile.id, {
            name: profile.name.trim(),
            expectedName: profile.expectedName,
          }),
    onSuccess: () => {
      setEditProfile(null);
      toast.add({
        title: tr('contractor_profile.updated_successfully'),
        type: 'success',
        timeout: 5000,
      });
      void queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes(activeSiteId!),
      });
    },
  });

  const assignExistingRepresentativeMutation = useMutation({
    mutationFn: async (input: { contractorId: string; userId: string }) => {
      if (!activeSiteId) throw new Error(tr('site_setup_view.an_active_site_must_be_selected'));
      return client.assignContractorRepresentative(accessToken!, activeSiteId, input.contractorId, {
        userId: input.userId,
      });
    },
    onSuccess: () => {
      const representative = siteRepresentatives.find((user) => user.id === existingRepId);
      setAssignRepError(null);
      notifyWorkflowSuccess(
        tr('messages.b88c8ce7f3f0', {
          value1: representative?.username ?? tr('common.selected_account'),
        }),
      );
      setExistingRepId('');
      setAssignRepContractorId('');
      setShowAssignRepModal(false);
      queryClient.invalidateQueries({
        queryKey: [...setupKey, 'contractor-representative-assignments', activeSiteId],
      });
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const assignSiteManagerMutation = useMutation({
    mutationFn: async (input: { siteId: string; userId: string }) => {
      const user = allUsers.find((candidate) => candidate.id === input.userId);
      if (!user)
        throw new Error(
          tr(
            'site_setup_view.the_selected_account_could_not_be_found_refresh_the_page_and_try_again',
          ),
        );

      return client.replaceUserRoleAssignments(
        accessToken!,
        input.userId,
        addSiteManagerAssignment(user.roleAssignments, input.siteId),
      );
    },
    onSuccess: (user) => {
      setManagerError(null);
      notifyWorkflowSuccess(tr('messages.2c107fddb236', { value1: user.username }));
      setSelectedManagerId('');
      setShowAssignManagerModal(false);
      queryClient.invalidateQueries({ queryKey: [...setupKey, 'users'] });
      void queryClient.invalidateQueries({ queryKey: ['account-management', apiUrl] });
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const revokeSiteManagerMutation = useMutation({
    mutationFn: ({ userId, siteId }: { userId: string; siteId: string }) =>
      client.revokeSiteManager(accessToken!, userId, siteId),
    onSuccess: async () => {
      setRevokeManagerId(null);
      setShowAssignManagerModal(false);
      toast.add({ title: tr('site_setup_view.manager_revoked'), type: 'success', timeout: 5000 });
      await queryClient.invalidateQueries({ queryKey: [...setupKey, 'users'] });
      void queryClient.invalidateQueries({ queryKey: ['account-management', apiUrl] });
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  const createSiteManagerMutation = useMutation({
    mutationFn: async (input: {
      username: string;
      displayName: string;
      temporaryPassword: string;
    }) => {
      if (!activeSiteId) throw new Error(tr('site_setup_view.an_active_site_must_be_selected'));

      return client.createUser(accessToken!, {
        username: input.username,
        displayName: input.displayName,
        temporaryPassword: input.temporaryPassword,
        roleAssignments: [{ role: 'SITE_MANAGER', siteId: activeSiteId }],
      });
    },
    onSuccess: (user) => {
      setCreateManagerError(null);
      notifyWorkflowSuccess(tr('messages.35eb7f0050a0', { value1: user.username }));
      setManagerUsername('');
      setManagerDisplayName('');
      setManagerPassword('');
      setShowCreateManagerModal(false);
      setShowAssignManagerModal(false);
      queryClient.invalidateQueries({ queryKey: [...setupKey, 'users'] });
      void queryClient.invalidateQueries({ queryKey: ['account-management', apiUrl] });
    },
    onError: (error) => notifyWorkflowFailure(error, true),
  });

  // ── Access Guard ────────────────────────────────────────────────────────────
  if (!canSetup) {
    return (
      <div className="max-w-md mx-auto mt-20 p-8 rounded-2xl bg-white border border-rose-200 text-center space-y-4 shadow-sm">
        <div className="w-12 h-12 rounded-xl bg-rose-50 text-rose-600 mx-auto flex items-center justify-center">
          <IconShield className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900">{tr('common.access_restricted')}</h2>
        <p className="text-xs text-slate-600 leading-relaxed">
          {tr(
            'site_setup_view.site_setup_requires_an_administrator_or_an_assigned_site_manager_your_current_role',
          )}
        </p>
      </div>
    );
  }

  // ── Handlers ───────────────────────────────────────────────────────────────
  const handleCreateSiteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (createSiteMutation.isPending) return;
    setSiteError(null);
    if (!siteName.trim()) {
      setSiteError(tr('site_setup_view.site_name_is_required'));
      return;
    }
    const code = siteCode.trim()
      ? siteCode.trim().toUpperCase()
      : siteName
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '-') +
        '-' +
        Math.floor(1000 + Math.random() * 9000);

    createSiteMutation.mutate({ code, name: siteName.trim() });
  };

  const handleCreateRepSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setRepError(null);
    const contractorId = repContractorId || preselectedContractorId || contractors[0]?.id;
    if (!activeSiteId || !contractorId) {
      setRepError(tr('site_setup_view.an_active_contractor_must_be_selected'));
      return;
    }
    if (
      contractorId === '__new__' &&
      (!repNewContractorName.trim() || !repStartDate || (repEndDate && repEndDate < repStartDate))
    ) {
      setRepError(tr('contractor_profile.check_fields'));
      return;
    }
    if (!repUsername.trim()) {
      setRepError(tr('common.username_is_required'));
      return;
    }
    if (!repDisplayName.trim()) {
      setRepError(tr('site_setup_view.display_name_is_required'));
      return;
    }
    if (!repPassword) {
      setRepError(tr('site_setup_view.temporary_password_is_required'));
      return;
    }

    createRepresentativeMutation.mutate({
      username: repUsername.trim(),
      displayName: repDisplayName.trim(),
      temporaryPassword: repPassword,
      contractorId,
    });
  };

  const openRepModalForContractor = (contractorId: string) => {
    setPreselectedContractorId(contractorId);
    setRepContractorId(contractorId || '__new__');
    setRepNewContractorName('');
    setRepStartDate(new Date().toLocaleDateString('en-CA'));
    setRepEndDate('');
    setRepError(null);
    setShowCreateRepModal(true);
  };

  const openAssignExistingRepModal = (contractorId: string) => {
    setAssignRepContractorId(contractorId);
    setExistingRepId('');
    setAssignRepError(null);
    setShowAssignRepModal(true);
  };

  const handleAssignExistingRepSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAssignRepError(null);
    if (!assignRepContractorId) {
      setAssignRepError(tr('site_setup_view.an_active_contractor_must_be_selected'));
      return;
    }
    if (!existingRepId) {
      setAssignRepError(tr('site_setup_view.please_select_an_existing_representative_account'));
      return;
    }

    assignExistingRepresentativeMutation.mutate({
      contractorId: assignRepContractorId,
      userId: existingRepId,
    });
  };

  const openAssignSiteManagerModal = () => {
    setSelectedManagerId('');
    setManagerError(null);
    setRevokeManagerId(null);
    setShowAssignManagerModal(true);
  };

  const openCreateSiteManagerModal = () => {
    setManagerUsername('');
    setManagerDisplayName('');
    setManagerPassword('');
    setShowManagerPassword(false);
    setCreateManagerError(null);
    setShowAssignManagerModal(false);
    setShowCreateManagerModal(true);
  };

  const handleAssignSiteManagerSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setManagerError(null);
    if (!activeSiteId) {
      setManagerError(tr('site_setup_view.please_select_an_active_site_first'));
      return;
    }
    if (!selectedManagerId) {
      setManagerError(tr('site_setup_view.please_select_an_existing_account'));
      return;
    }

    if (assignSiteManagerMutation.isPending || siteManagers.length > 0) return;
    assignSiteManagerMutation.mutate({ siteId: activeSiteId, userId: selectedManagerId });
  };

  const handleCreateSiteManagerSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateManagerError(null);
    if (createSiteManagerMutation.isPending || siteManagers.length > 0) return;
    if (!activeSiteId) {
      setCreateManagerError(tr('site_setup_view.please_select_an_active_site_first'));
      return;
    }
    if (!managerUsername.trim()) {
      setCreateManagerError(tr('common.username_is_required'));
      return;
    }
    if (!managerDisplayName.trim()) {
      setCreateManagerError(tr('site_setup_view.display_name_is_required'));
      return;
    }
    if (!managerPassword) {
      setCreateManagerError(tr('site_setup_view.temporary_password_is_required'));
      return;
    }

    createSiteManagerMutation.mutate({
      username: managerUsername.trim(),
      displayName: managerDisplayName.trim(),
      temporaryPassword: managerPassword,
    });
  };

  const siteWritePending =
    createSiteMutation.isPending ||
    renameSiteMutation.isPending ||
    createRepresentativeMutation.isPending ||
    assignExistingRepresentativeMutation.isPending ||
    assignSiteManagerMutation.isPending ||
    revokeSiteManagerMutation.isPending ||
    createSiteManagerMutation.isPending ||
    renameProfile.isPending;

  const refreshSetup = () => {
    void sitesQuery.refetch();
    if (isAdmin || isManager) void usersQuery.refetch();
    if (isManager && activeSiteId) {
      void contractorsQuery.refetch();
      void representativeAssignmentsQuery.refetch();
      void queryClient.invalidateQueries({
        queryKey: [...setupKey, 'participations', activeSiteId],
      });
    }
  };

  const selectSite = (siteId: string) => {
    if (siteId === activeSiteId || siteWritePending) return;
    setSelectedSiteId(siteId);
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-300">
      {isManager && detailContractor && detailContractor.siteId === activeSiteId && (
        <ManagerContractorDetails
          key={`${detailContractor.siteId}-${detailContractor.contractorId}`}
          apiUrl={apiUrl}
          siteId={detailContractor.siteId}
          contractorId={detailContractor.contractorId}
          onClose={() => setDetailContractor(null)}
        />
      )}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#041D2E]">
            {tr('common.site_setup')}
          </h1>
          <p className="mt-1 text-sm text-slate-500">{tr('siteSetup.subtitle')}</p>
        </div>
        {isAdmin && sitesQuery.isSuccess && (
          <Button
            variant="outline"
            leftIcon={<IconPlus className="h-4 w-4" />}
            onClick={() => {
              setSiteError(null);
              setSiteName('');
              setSiteCode('');
              setShowCreateSiteModal(true);
            }}
          >
            {tr('common.new_site')}
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 bg-white p-4">
        <label htmlFor="setup-site" className="text-sm font-semibold text-slate-700">
          {tr('siteOps.siteLabel')}
        </label>
        <div className="min-w-0 flex-1 sm:max-w-xl">
          <SmartSelect
            id="setup-site"
            className="h-10! rounded-lg! bg-white! py-2! font-medium!"
            searchable
            value={activeSiteId ?? ''}
            disabled={sitesQuery.isPending || siteWritePending}
            placeholder={
              sitesQuery.isPending ? tr('common.loading_sites') : tr('common.no_site_selected')
            }
            searchPlaceholder={tr('site_setup_view.search_site_name_or_code')}
            options={sites.map((site) => ({
              value: site.id,
              label: `${site.name} · ${site.code}`,
            }))}
            onChange={selectSite}
          />
        </div>
        <Button
          variant="outline"
          className="ml-auto min-h-10"
          isLoading={sitesQuery.isFetching || contractorsQuery.isFetching || usersQuery.isFetching}
          leftIcon={<IconRefreshCw className="h-4 w-4" />}
          onClick={refreshSetup}
        >
          {tr('common.refresh')}
        </Button>
      </div>

      {selectedSiteId !== null && sitesQuery.isSuccess && !selectedSite && (
        <p
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"
        >
          {tr('admin_sites.invalid_selection')}
        </p>
      )}
      {sitesQuery.isError && (
        <p
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          {tr('siteSetup.directoryError')}{' '}
          <button type="button" className="underline" onClick={() => void sitesQuery.refetch()}>
            {tr('common.retry')}
          </button>
        </p>
      )}
      {sitesQuery.isPending ? (
        <p role="status" className="py-12 text-center text-sm text-slate-500">
          {tr('common.loading_sites')}
        </p>
      ) : sitesQuery.isError ? null : !selectedSite ? (
        <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          {sites.length ? tr('common.no_site_selected') : tr('siteSetup.noSites')}
        </div>
      ) : (
        <>
          {isAdmin && (
            <section className="rounded-lg border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-[#041D2E]">{selectedSite.name}</h2>
                  <p className="mt-1 text-xs text-slate-500">{selectedSite.code}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() => {
                      renameSiteMutation.reset();
                      setRenameSite({ id: selectedSite.id, name: selectedSite.name });
                    }}
                  >
                    {tr('admin_sites.rename')}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!managersLoaded}
                    onClick={openAssignSiteManagerModal}
                    leftIcon={<IconShield className="h-4 w-4" />}
                  >
                    {siteManagers.length === 0
                      ? tr('common.assign_site_manager')
                      : tr('common.manage_site_managers')}
                  </Button>
                </div>
              </div>
              <div className="mt-5 border-t border-slate-100 pt-4 text-sm">
                <h3 className="font-medium text-slate-700">{tr('common.site_manager')}</h3>
                {!managersLoaded ? (
                  <p role={usersQuery.isError ? 'alert' : 'status'} className="mt-2 text-amber-800">
                    {usersQuery.isError
                      ? tr('common.account_data_unavailable')
                      : tr('common.loading_accounts')}
                  </p>
                ) : siteManagers.length ? (
                  <ul className="mt-2 space-y-2">
                    {siteManagers.map((manager) => (
                      <li key={manager.id} className="flex flex-wrap items-center gap-3">
                        <span className="font-medium">
                          {manager.displayName || `@${manager.username}`}
                        </span>
                        <span className="text-xs text-slate-500">@{manager.username}</span>
                        <span
                          className={`rounded px-2 py-1 text-xs ${manager.isActive && !manager.mustChangePassword ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}
                        >
                          {!manager.isActive
                            ? tr('common.disabled')
                            : manager.mustChangePassword
                              ? tr('common.password_change_required')
                              : tr('common.ready_to_approve')}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-amber-800">{tr('common.not_assigned_yet')}</p>
                )}
                {!isManager && (
                  <p className="mt-3 text-sm text-slate-500">{tr('siteSetup.managerHint')}</p>
                )}
              </div>
            </section>
          )}

          {isManager && activeSiteId && accessToken && currentUser && (
            <>
              <div
                role="tablist"
                aria-label={tr('siteSetup.tasks')}
                className="flex overflow-x-auto border-b border-slate-200"
                onKeyDown={(event) => {
                  const tabs = Array.from(
                    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
                  );
                  const index = tabs.indexOf(event.target as HTMLButtonElement);
                  if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
                    return;
                  event.preventDefault();
                  const next =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? tabs.length - 1
                        : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) %
                          tabs.length;
                  tabs[next]?.focus();
                  tabs[next]?.click();
                }}
              >
                {(
                  ['contractors', 'representatives', 'zones', 'zone-assignments', 'gates'] as const
                ).map((tab) => (
                  <button
                    key={tab}
                    id={`setup-tab-${tab}`}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab}
                    aria-controls={`setup-panel-${tab}`}
                    tabIndex={activeTab === tab ? 0 : -1}
                    onClick={() => setActiveTab(tab)}
                    className={`flex shrink-0 items-center gap-2 border-b-2 px-4 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-[#F66B17] ${activeTab === tab ? 'border-[#F66B17] text-[#041D2E]' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
                  >
                    {tr(tab === 'zone-assignments' ? 'siteSetup.assignments' : `siteSetup.${tab}`)}
                    {(tab === 'contractors' || tab === 'representatives') && (
                      <span
                        aria-hidden="true"
                        className="rounded bg-slate-100 px-1.5 text-xs font-medium text-slate-600"
                      >
                        {(tab === 'contractors' ? contractorsQuery.isSuccess : usersQuery.isSuccess)
                          ? tab === 'contractors'
                            ? contractors.length
                            : siteRepresentatives.length
                          : '—'}
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <div
                id={`setup-panel-${activeTab}`}
                role="tabpanel"
                aria-labelledby={`setup-tab-${activeTab}`}
                tabIndex={0}
                className="min-w-0 focus-visible:outline-2 focus-visible:outline-[#F66B17]"
              >
                {activeTab === 'contractors' && (
                  <SiteContractorDirectory
                    key={activeSiteId}
                    apiUrl={apiUrl}
                    token={accessToken}
                    userId={currentUser.id}
                    siteId={activeSiteId}
                    contractors={contractors}
                    representatives={siteRepresentatives}
                    assignments={representativeAssignments}
                    loading={
                      contractorsQuery.isPending ||
                      usersQuery.isPending ||
                      representativeAssignmentsQuery.isPending
                    }
                    error={
                      contractorsQuery.isError ||
                      usersQuery.isError ||
                      representativeAssignmentsQuery.isError
                    }
                    onRetry={refreshSetup}
                    onCreate={() => openRepModalForContractor('')}
                    onAssign={openAssignExistingRepModal}
                    onEdit={(contractor) => {
                      renameProfile.reset();
                      setEditProfile({
                        kind: 'contractor',
                        id: contractor.id,
                        name: contractor.name,
                        expectedName: contractor.name,
                      });
                    }}
                    onDetails={(contractorId) =>
                      setDetailContractor({ siteId: activeSiteId, contractorId })
                    }
                  />
                )}

                {activeTab === 'representatives' && (
                  <section className="rounded-lg border border-slate-200 bg-white">
                    <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                      <h2 className="text-lg font-semibold text-[#041D2E]">
                        {tr('siteSetup.representatives')}
                      </h2>
                      <Button
                        variant="primary"
                        onClick={() => openRepModalForContractor('')}
                        leftIcon={<IconPlus className="h-4 w-4" />}
                      >
                        {tr('common.create_representative')}
                      </Button>
                    </div>
                    {usersQuery.isError ||
                    representativeAssignmentsQuery.isError ||
                    contractorsQuery.isError ? (
                      <div
                        role="alert"
                        className="m-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-800"
                      >
                        {tr('siteSetup.directoryError')}{' '}
                        <Button variant="outline" onClick={refreshSetup}>
                          {tr('common.retry')}
                        </Button>
                      </div>
                    ) : usersQuery.isPending ||
                      representativeAssignmentsQuery.isPending ||
                      contractorsQuery.isPending ? (
                      <p role="status" className="p-8 text-center text-sm text-slate-500">
                        {tr('common.loading_representative_accounts')}
                      </p>
                    ) : !siteRepresentatives.length ? (
                      <div className="p-10 text-center">
                        <h3 className="font-medium">{tr('common.no_representatives_found')}</h3>
                        <p className="mt-2 text-sm text-slate-500">
                          {tr(
                            'site_setup_view.no_contractor_representative_accounts_are_linked_to_this_site_yet',
                          )}
                        </p>
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[640px] text-left text-sm">
                          <thead className="border-y border-slate-200 bg-slate-50 text-xs text-slate-600">
                            <tr>
                              <th scope="col" className="px-5 py-3">
                                {tr('siteSetup.representatives')}
                              </th>
                              <th scope="col" className="px-5 py-3">
                                {tr('siteSetup.contractors')}
                              </th>
                              <th scope="col" className="px-5 py-3">
                                {tr('common.status')}
                              </th>
                              <th scope="col" className="px-5 py-3">
                                {tr('common.action')}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {siteRepresentatives.map((rep) => {
                              const linkedContractors = contractors.filter((contractor) =>
                                representativeAssignments.some(
                                  (assignment) =>
                                    assignment.userId === rep.id &&
                                    assignment.contractorId === contractor.id,
                                ),
                              );
                              return (
                                <tr key={rep.id} className="align-top">
                                  <th scope="row" className="break-words px-5 py-4 font-medium">
                                    {rep.displayName}
                                    <span className="mt-1 block text-xs font-normal text-slate-500">
                                      @{rep.username}
                                    </span>
                                  </th>
                                  <td className="px-5 py-4">
                                    {linkedContractors.length ? (
                                      linkedContractors.map((contractor) => (
                                        <p key={contractor.id}>{contractor.name}</p>
                                      ))
                                    ) : (
                                      <span className="text-slate-500">
                                        {tr('common.not_linked')}
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-5 py-4">
                                    <span
                                      className={`rounded px-2 py-1 text-xs ${rep.isActive ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}
                                    >
                                      {rep.isActive
                                        ? tr('common.active')
                                        : tr('common.inactive_ac7c94')}
                                    </span>
                                  </td>
                                  <td className="px-5 py-4">
                                    <button
                                      type="button"
                                      className="text-sm text-[#C6530E] hover:underline focus-visible:outline-2"
                                      onClick={() => {
                                        renameProfile.reset();
                                        setEditProfile({
                                          kind: 'representative',
                                          id: rep.id,
                                          name: rep.displayName,
                                          expectedName: rep.displayName,
                                        });
                                      }}
                                    >
                                      {tr('contractor_profile.edit_representative')}
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>
                )}
                {activeTab === 'zones' && (
                  <SiteZoneSetup
                    key={activeSiteId}
                    apiUrl={apiUrl}
                    token={accessToken}
                    siteId={activeSiteId}
                    userId={currentUser.id}
                  />
                )}
                {activeTab === 'zone-assignments' && (
                  <ContractorZoneSetup
                    key={activeSiteId}
                    apiUrl={apiUrl}
                    token={accessToken}
                    siteId={activeSiteId}
                    userId={currentUser.id}
                  />
                )}
                {activeTab === 'gates' && (
                  <SiteGatesPanel
                    key={activeSiteId}
                    client={client}
                    apiUrl={apiUrl}
                    token={accessToken}
                    siteId={activeSiteId}
                    sessionScope={currentUser.id}
                    canManage
                  />
                )}
              </div>
            </>
          )}
        </>
      )}

      {/* ── MODAL 1: Assign Site Manager Modal ───────────────────────────────── */}
      <Dialog
        open={showAssignManagerModal}
        title={tr('common.assign_site_manager')}
        maxWidth="lg"
        onClose={() => {
          if (!(assignSiteManagerMutation.isPending || revokeSiteManagerMutation.isPending))
            setShowAssignManagerModal(false);
        }}
      >
        <form onSubmit={handleAssignSiteManagerSubmit} className="space-y-4">
          {managerError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-rose-700 text-xs">
              <IconAlertCircle className="w-4 h-4 shrink-0" />
              <span>{localizedError(managerError ?? undefined)}</span>
            </div>
          )}

          {siteManagers.length > 0 ? (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs leading-relaxed">
              {tr('common.assigned_site_managers')}{' '}
              <span className="font-bold">
                {siteManagers
                  .map(
                    (manager) =>
                      `${manager.displayName || `@${manager.username}`} (${!manager.isActive ? tr('common.disabled') : manager.mustChangePassword ? tr('common.password_change_required') : tr('common.ready_to_approve')})`,
                  )
                  .join(', ')}
              </span>
              {siteManagers.map((manager) => (
                <div key={manager.id} className="mt-3">
                  {revokeManagerId === manager.id ? (
                    <div className="space-y-2">
                      <p>
                        {tr('site_setup_view.revoke_manager_confirm', {
                          name: manager.displayName || manager.username,
                          site: selectedSite?.name,
                        })}
                      </p>
                      <div className="flex gap-2">
                        <Button
                          variant="destructive"
                          isLoading={revokeSiteManagerMutation.isPending}
                          type="button"
                          className="min-h-10"
                          disabled={revokeSiteManagerMutation.isPending}
                          onClick={() =>
                            activeSiteId &&
                            revokeSiteManagerMutation.mutate({
                              userId: manager.id,
                              siteId: activeSiteId,
                            })
                          }
                        >
                          {tr('site_setup_view.confirm_revoke')}
                        </Button>
                        <Button
                          variant="outline"
                          type="button"
                          className="min-h-10"
                          disabled={revokeSiteManagerMutation.isPending}
                          onClick={() => setRevokeManagerId(null)}
                        >
                          {tr('common.cancel')}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button
                      variant="destructive"
                      type="button"
                      className="min-h-10"
                      onClick={() => setRevokeManagerId(manager.id)}
                    >
                      {tr('site_setup_view.revoke_manager')}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          ) : null}
          {siteManagers.length === 0 &&
            (assignableSiteManagers.length > 0 ? (
              <SmartSelect
                id="site-manager-select"
                label={tr('common.site_manager_account')}
                fieldRequired
                placeholder={tr('site_setup_view.select_an_existing_site_manager')}
                value={selectedManagerId}
                onChange={setSelectedManagerId}
                searchable
                searchPlaceholder={tr('common.search_account')}
                options={assignableSiteManagers.map((manager) => ({
                  value: manager.id,
                  label: manager.displayName,
                  badge: `@${manager.username}`,
                }))}
              />
            ) : (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs leading-relaxed">
                {tr('site_setup_view.no_active_account_with_the')}{' '}
                <span className="font-bold">{tr('common.site_manager_ada41a')}</span>{' '}
                {tr('site_setup_view.role_is_available_for_this_site')}
              </div>
            ))}

          <Button
            variant="outline"
            type="button"
            onClick={openCreateSiteManagerModal}
            disabled={siteManagers.length > 0}
            title={siteManagers.length > 0 ? tr('admin_sites.occupied') : undefined}
            className="min-h-10"
          >
            {tr('site_setup_view.create_new_site_manager')}
          </Button>

          {siteManagers.length > 0 && (
            <p className="text-xs text-amber-800">{tr('admin_sites.occupied')}</p>
          )}
          <div className="p-3 rounded-xl bg-blue-50 border border-blue-100 text-blue-800 text-xs leading-relaxed">
            {tr(
              'site_setup_view.existing_role_assignments_for_this_account_will_be_preserved_the_site_manager_role',
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <Button
              variant="outline"
              type="button"
              disabled={assignSiteManagerMutation.isPending}
              onClick={() => setShowAssignManagerModal(false)}
              className="min-h-10"
            >
              {tr('common.cancel')}
            </Button>

            <Button
              variant="primary"
              isLoading={assignSiteManagerMutation.isPending}
              leftIcon={<IconShield className="h-3.5 w-3.5" />}
              type="submit"
              disabled={
                siteManagers.length > 0 ||
                assignSiteManagerMutation.isPending ||
                assignableSiteManagers.length === 0 ||
                !selectedManagerId
              }
              className="min-h-10"
            >
              <span>
                {assignSiteManagerMutation.isPending
                  ? tr('common.assigning_085b87')
                  : tr('common.assign_site_manager')}
              </span>
            </Button>
          </div>
        </form>{' '}
      </Dialog>

      {/* ── MODAL 2: Create Site Manager Modal ──────────────────────────────── */}
      <Dialog
        open={showCreateManagerModal}
        title={tr('common.create_site_manager')}
        maxWidth="lg"
        onClose={() => {
          if (!createSiteManagerMutation.isPending) setShowCreateManagerModal(false);
        }}
      >
        <form onSubmit={handleCreateSiteManagerSubmit} className="space-y-4">
          {createManagerError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-rose-700 text-xs">
              <IconAlertCircle className="w-4 h-4 shrink-0" />
              <span>{localizedError(createManagerError ?? undefined)}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label
                htmlFor="site-manager-username-input"
                className="block text-xs font-bold text-slate-700"
              >
                {tr('common.username')} <span className="text-rose-500">*</span>
              </label>
              <input
                id="site-manager-username-input"
                type="text"
                required
                placeholder={tr('common.e_g_manager_site_a')}
                value={managerUsername}
                onChange={(e) => setManagerUsername(e.target.value)}
                className="min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="site-manager-displayname-input"
                className="block text-xs font-bold text-slate-700"
              >
                {tr('common.display_name_18d67c')} <span className="text-rose-500">*</span>
              </label>
              <input
                id="site-manager-displayname-input"
                type="text"
                required
                placeholder={tr('site_setup_view.e_g_nguyen_van_a')}
                value={managerDisplayName}
                onChange={(e) => setManagerDisplayName(e.target.value)}
                className="min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="site-manager-password-input"
              className="block text-xs font-bold text-slate-700"
            >
              {tr('common.temporary_password')} <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <input
                id="site-manager-password-input"
                type={showManagerPassword ? 'text' : 'password'}
                required
                placeholder={tr('site_setup_view.must_meet_policy_min_8_chars_aa1')}
                value={managerPassword}
                onChange={(e) => setManagerPassword(e.target.value)}
                className="min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 pr-16 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
              />
              <button
                type="button"
                onClick={() => setShowManagerPassword(!showManagerPassword)}
                className="absolute right-1 top-1/2 inline-flex min-h-10 min-w-10 -translate-y-1/2 items-center justify-center rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                {showManagerPassword ? tr('common.hide') : tr('common.show')}
              </button>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-blue-50 border border-blue-100 text-blue-800 text-xs leading-relaxed">
            {tr('site_setup_view.this_account_will_be_created_with_the')}{' '}
            <span className="font-bold">{tr('common.site_manager_ada41a')}</span>{' '}
            {tr('site_setup_view.role_for_this_site')}
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <Button
              variant="outline"
              type="button"
              disabled={createSiteManagerMutation.isPending}
              onClick={() => setShowCreateManagerModal(false)}
              className="min-h-10"
            >
              {tr('common.cancel')}
            </Button>
            <Button
              variant="primary"
              isLoading={createSiteManagerMutation.isPending}
              leftIcon={<IconShield className="h-3.5 w-3.5" />}
              type="submit"
              disabled={createSiteManagerMutation.isPending}
              className="min-h-10"
            >
              <span>
                {createSiteManagerMutation.isPending
                  ? tr('common.creating_def709')
                  : tr('common.create_site_manager')}
              </span>
            </Button>
          </div>
        </form>{' '}
      </Dialog>

      {/* ── MODAL 3: Create Site Modal ───────────────────────────────────────── */}
      <Dialog
        open={showCreateSiteModal}
        title={tr('common.create_new_site')}
        maxWidth="lg"
        onClose={() => {
          if (!createSiteMutation.isPending) setShowCreateSiteModal(false);
        }}
      >
        <form onSubmit={handleCreateSiteSubmit} className="space-y-4">
          {siteError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-rose-700 text-xs">
              <IconAlertCircle className="w-4 h-4 shrink-0" />
              <span>{localizedError(siteError ?? undefined)}</span>
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="site-name-input" className="block text-xs font-bold text-slate-700">
              {tr('common.site_name')} <span className="text-rose-500">*</span>
            </label>
            <input
              id="site-name-input"
              type="text"
              required
              placeholder={tr('site_setup_view.e_g_landmark_81_tower_phase_2')}
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
              className="min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="site-code-input" className="block text-xs font-bold text-slate-700">
              {tr('common.site_code')}{' '}
              <span className="text-slate-400 font-normal">
                {tr('site_setup_view.optional_auto_generated_if_blank')}
              </span>
            </label>
            <input
              id="site-code-input"
              type="text"
              placeholder={tr('common.e_g_lm81_p2')}
              value={siteCode}
              onChange={(e) => setSiteCode(e.target.value)}
              className="min-h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 uppercase outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            <Button
              variant="outline"
              type="button"
              disabled={createSiteMutation.isPending}
              onClick={() => setShowCreateSiteModal(false)}
              className="min-h-10"
            >
              {tr('common.cancel')}
            </Button>

            <Button
              variant="primary"
              isLoading={createSiteMutation.isPending}
              leftIcon={<IconPlus className="h-3.5 w-3.5" />}
              type="submit"
              disabled={createSiteMutation.isPending}
              className="min-h-10"
            >
              <span>
                {createSiteMutation.isPending
                  ? tr('common.creating_def709')
                  : tr('common.create_site')}
              </span>
            </Button>
          </div>
        </form>{' '}
      </Dialog>

      <Dialog
        open={Boolean(renameSite)}
        title={tr('admin_sites.rename')}
        onClose={() => {
          if (!renameSiteMutation.isPending) setRenameSite(null);
        }}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (renameSite && renameSite.name.trim() && !renameSiteMutation.isPending)
              renameSiteMutation.mutate(renameSite);
          }}
        >
          <label className="block space-y-2 text-xs font-semibold text-slate-700">
            <span>{tr('admin_sites.name')}</span>
            <input
              className="min-h-10 w-full rounded-xl border border-slate-200 px-3 text-xs text-slate-800 focus:border-[#F66B17] focus:outline-none focus:ring-2 focus:ring-orange-100"
              required
              maxLength={255}
              value={renameSite?.name ?? ''}
              disabled={renameSiteMutation.isPending}
              onChange={(event) =>
                setRenameSite((current) =>
                  current ? { ...current, name: event.target.value } : null,
                )
              }
            />
          </label>
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
            <Button
              variant="outline"
              className="min-h-10"
              disabled={renameSiteMutation.isPending}
              onClick={() => setRenameSite(null)}
            >
              {tr('common.cancel')}
            </Button>
            <Button
              variant="primary"
              isLoading={renameSiteMutation.isPending}
              type="submit"
              className="min-h-10"
              disabled={renameSiteMutation.isPending || !renameSite?.name.trim()}
            >
              {tr('accounts.confirm')}
            </Button>
          </div>
        </form>
      </Dialog>

      {/* ── MODAL 5: Assign Existing Representative Modal ───────────────────── */}
      {showAssignRepModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#071A2B]/40 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-4 animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[#071A2B] text-white flex items-center justify-center">
                  <IconUsers className="w-4 h-4 text-[#F66B17]" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {tr('common.assign_existing_representative')}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {tr(
                      'site_setup_view.link_an_existing_representative_account_to_a_contractor_on_value',
                      { value1: selectedSite?.name },
                    )}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAssignRepModal(false)}
                className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer"
              >
                <IconX className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAssignExistingRepSubmit} className="space-y-4">
              {assignRepError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-rose-700 text-xs">
                  <IconAlertCircle className="w-4 h-4 shrink-0" />
                  <span>{localizedError(assignRepError ?? undefined)}</span>
                </div>
              )}

              <SmartSelect
                id="existing-rep-contractor-select"
                label={tr('common.target_contractor')}
                fieldRequired
                value={assignRepContractorId}
                onChange={(value) => {
                  setAssignRepContractorId(value);
                  setExistingRepId('');
                }}
                options={contractors.map((contractor) => ({
                  value: contractor.id,
                  label: contractor.name,
                }))}
              />

              {assignableRepresentatives.length > 0 ? (
                <SmartSelect
                  id="existing-representative-select"
                  label={tr('common.representative_account')}
                  fieldRequired
                  placeholder={tr('site_setup_view.select_an_existing_representative')}
                  value={existingRepId}
                  onChange={setExistingRepId}
                  searchable
                  searchPlaceholder={tr('common.search_representative')}
                  options={assignableRepresentatives.map((representative) => ({
                    value: representative.id,
                    label: representative.displayName,
                    badge: `@${representative.username}`,
                  }))}
                />
              ) : (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs leading-relaxed">
                  {tr(
                    'site_setup_view.no_eligible_active_representative_account_is_available_for_this_contractor_create',
                  )}
                  <span className="font-bold">{tr('common.create_representative')}</span>{' '}
                  {tr('site_setup_view.first_or_choose_another_contractor')}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAssignRepModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {tr('common.cancel')}
                </button>

                <button
                  type="submit"
                  disabled={
                    assignExistingRepresentativeMutation.isPending ||
                    assignableRepresentatives.length === 0
                  }
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#071A2B] text-white text-xs font-bold hover:bg-[#0E2841] transition-all cursor-pointer shadow-xs disabled:opacity-50"
                >
                  {assignExistingRepresentativeMutation.isPending ? (
                    <IconLoader className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <IconUsers className="w-3.5 h-3.5 text-[#F66B17]" />
                  )}
                  <span>
                    {assignExistingRepresentativeMutation.isPending
                      ? tr('common.assigning_085b87')
                      : tr('common.assign_representative')}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── MODAL 6: Create Representative Modal ────────────────────────────── */}
      {editProfile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !renameProfile.isPending) setEditProfile(null);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-profile-title"
            className="w-full max-w-lg rounded-2xl bg-white p-6 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              renameProfile.mutate(editProfile);
            }}
          >
            <h3 id="edit-profile-title" className="font-bold">
              {tr(
                editProfile.kind === 'contractor'
                  ? 'contractor_profile.edit_contractor'
                  : 'contractor_profile.edit_representative',
              )}
            </h3>
            <label className="grid gap-2 text-sm">
              {tr(
                editProfile.kind === 'contractor'
                  ? 'contractor_profile.contractor_name'
                  : 'common.display_name_18d67c',
              )}
              <input
                autoFocus
                required
                maxLength={255}
                className="rounded-lg border p-2"
                value={editProfile.name}
                onChange={(event) => setEditProfile({ ...editProfile, name: event.target.value })}
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={renameProfile.isPending}
                className="rounded-lg border px-4 py-2"
                onClick={() => setEditProfile(null)}
              >
                {tr('common.cancel')}
              </button>
              <button
                disabled={renameProfile.isPending || !editProfile.name.trim()}
                className="rounded-lg bg-[#041D2E] px-4 py-2 text-white"
              >
                {tr('contractor_profile.save')}
              </button>
            </div>
          </form>
        </div>
      )}
      {showCreateRepModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#071A2B]/40 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-4 animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[#071A2B] text-white flex items-center justify-center">
                  <IconUser className="w-4 h-4 text-[#F66B17]" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {tr('common.create_contractor_representative')}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    {tr('site_setup_view.provision_login_and_link_to_contractor_on_value', {
                      value1: selectedSite?.name,
                    })}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateRepModal(false)}
                className="w-7 h-7 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer"
              >
                <IconX className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleCreateRepSubmit}
              className="space-y-4 max-h-[75vh] overflow-y-auto"
            >
              {repError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-rose-700 text-xs">
                  <IconAlertCircle className="w-4 h-4 shrink-0" />
                  <span>{localizedError(repError ?? undefined)}</span>
                </div>
              )}

              {/* Contractor Select */}
              <div className="space-y-1">
                <SmartSelect
                  id="rep-contractor-select"
                  label={tr('common.target_contractor')}
                  fieldRequired
                  value={repContractorId || preselectedContractorId || contractors[0]?.id || ''}
                  onChange={setRepContractorId}
                  options={[
                    { value: '__new__', label: tr('contractor_profile.new_contractor') },
                    ...contractors.map((c) => ({
                      value: c.id,
                      label: c.name,
                    })),
                  ]}
                />
              </div>

              {repContractorId === '__new__' && (
                <fieldset
                  disabled={createRepresentativeMutation.isPending}
                  className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 space-y-4"
                >
                  <legend className="text-xs font-bold">
                    {tr('contractor_profile.new_contractor')}
                  </legend>
                  <SmartInput
                    label={tr('contractor_profile.contractor_name')}
                    required
                    maxLength={255}
                    value={repNewContractorName}
                    onChange={(event) => setRepNewContractorName(event.target.value)}
                  />
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <SmartDatePicker
                      label={tr('contractor_profile.start_date')}
                      fieldRequired
                      disablePast={false}
                      max={new Date().toLocaleDateString('en-CA')}
                      value={repStartDate}
                      onChange={setRepStartDate}
                    />
                    <SmartDatePicker
                      label={tr('contractor_profile.end_date')}
                      disablePast={false}
                      min={repStartDate}
                      clearable
                      value={repEndDate}
                      onChange={setRepEndDate}
                    />
                  </div>
                  <p className="text-xs text-slate-600">
                    {tr('contractor_profile.active_interval')}
                  </p>
                </fieldset>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label
                    htmlFor="rep-username-input"
                    className="block text-xs font-bold text-slate-700"
                  >
                    {tr('common.username')} <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="rep-username-input"
                    type="text"
                    required
                    placeholder={tr('common.e_g_rep_vinaconex')}
                    value={repUsername}
                    onChange={(e) => setRepUsername(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="rep-displayname-input"
                    className="block text-xs font-bold text-slate-700"
                  >
                    {tr('common.display_name_18d67c')} <span className="text-rose-500">*</span>
                  </label>
                  <input
                    id="rep-displayname-input"
                    type="text"
                    required
                    placeholder={tr('site_setup_view.e_g_nguyen_van_a')}
                    value={repDisplayName}
                    onChange={(e) => setRepDisplayName(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="rep-password-input"
                  className="block text-xs font-bold text-slate-700"
                >
                  {tr('common.temporary_password')} <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    id="rep-password-input"
                    type={showRepPassword ? 'text' : 'password'}
                    required
                    placeholder={tr('site_setup_view.must_meet_policy_min_8_chars_aa1')}
                    value={repPassword}
                    onChange={(e) => setRepPassword(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 pr-16 text-xs text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowRepPassword(!showRepPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showRepPassword ? tr('common.hide') : tr('common.show')}
                  </button>
                </div>
                <p className="text-[10px] text-slate-400 flex items-center gap-1 mt-1">
                  <IconKey className="w-3 h-3" />
                  {tr(
                    'site_setup_view.user_will_be_prompted_to_update_this_password_upon_initial_login',
                  )}
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCreateRepModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  {tr('common.cancel')}
                </button>

                <button
                  type="submit"
                  disabled={createRepresentativeMutation.isPending}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#071A2B] text-white text-xs font-bold hover:bg-[#0E2841] transition-all cursor-pointer shadow-xs disabled:opacity-50"
                >
                  {createRepresentativeMutation.isPending ? (
                    <IconLoader className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <IconUser className="w-3.5 h-3.5 text-[#F66B17]" />
                  )}
                  <span>
                    {createRepresentativeMutation.isPending
                      ? tr('common.provisioning')
                      : tr('site_setup_view.create_assign_account')}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
