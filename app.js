(function () {
    const SUPABASE_URL = 'https://zntmtfbvxkkkyqvtgsfy.supabase.co';
    const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_dYBQSKOmVMJ6oPfAXhKlAA_B5K7XohC';
    const DOCUMENT_BUCKET = 'courier-documents';
    const COURIER_DEFAULT_MAP_CENTER = [-2.5297, -44.3068];
    const COURIER_GEOCODING_LOCALITY = 'Matões do Norte - MA, Brasil';
    const ADMIN_EMAILS = new Set(['ericksanttos81@gmail.com', 'oklajunior26@gmail.com']);
    const ACTIVE_STATUSES = ['accepted', 'pickup_started', 'collected', 'in_transit'];
    const STATUS_LABELS = {
        pending: 'Aguardando entregador',
        accepted: 'Aceito',
        pickup_started: 'Coleta iniciada',
        collected: 'Produto retirado',
        in_transit: 'Em trajeto',
        delivered: 'Entregue',
        cancelled: 'Cancelado',
        expired: 'Expirado',
        aguardando_entregador: 'Aguardando entregador',
        entregador_a_caminho: 'A caminho da coleta',
        objeto_coletado: 'Produto retirado',
        em_entrega: 'Em trajeto',
        entregue: 'Entregue'
    };
    const app = {
        client: null,
        user: null,
        profile: null,
        courier: null,
        settings: {
            minimum_fee: 8,
            motorcycle_per_km: 2.5,
            bicycle_per_km: 1.8,
            additional_fee: 0,
            commission_enabled: true,
            platform_fee_percent: 15,
            allow_cancel_after_acceptance: false
        },
        orders: [],
        adminOrders: [],
        adminProfileById: new Map(),
        adminOrderOffset: 0,
        adminOrderTotal: 0,
        adminOrderPageSize: 50,
        authMode: 'login',
        passwordRecovery: {
            email: '',
            verified: false
        },
        selectedVehicle: 'motorcycle',
        refreshTimer: null
    };
    let courierMap = null;
    let courierPickupMarker = null;
    let courierDropoffMarker = null;
    let courierRouteLine = null;
    let courierLocationMarker = null;
    let courierMapRouteKey = '';
    let courierMapOrderKey = '';
    let courierMapEnabled = false;
    let lastCourierGeocodeAt = 0;
    let courierLocationWatchId = null;
    let courierTrackingOrderId = null;
    let courierLocationSyncUnavailableOrderId = null;
    let courierLocationLastSentAt = 0;
    let courierLocationRequestPromise = null;
    let courierLocationRequestedAt = 0;
    let courierAvailableOffers = [];
    let courierActiveOrder = null;
    let courierCancelledOrders = [];
    let courierSelectedDeliveryTab = 'pending';
    let courierScheduledOfferLocationWatchId = null;
    let courierScheduledOfferLocation = null;
    let courierScheduledOfferLocationRequested = false;
    let courierScheduledOfferRefreshTimer = null;
    let courierOfferCountdown = null;
    let courierOfferAudioContext = null;
    let courierOfferAudioResumePending = false;
    let pendingCourierOfferBellId = null;
    let courierOfferAudioSupportWarned = false;
    const courierRungOfferIds = new Set();
    const courierDeliveryFinalizations = new Set();
    let clientLocationChannel = null;
    let clientOrdersChannel = null;
    let courierOrdersChannel = null;
    let clientTrackingOrderId = null;
    let clientTrackingVehicleType = null;
    let clientCourierMarker = null;
    let clientLocationUpdatedAt = 0;
    let clientOrdersRefreshTimer = null;
    let courierOrdersRefreshTimer = null;
    const markerAnimations = new WeakMap();
    let legalModalTrigger = null;
    let loginSuccessMessageTimeout = null;

    function showMessage(message, type) {
        if (loginSuccessMessageTimeout !== null) {
            clearTimeout(loginSuccessMessageTimeout);
            loginSuccessMessageTimeout = null;
        }
        const element = document.getElementById('app-message');
        const style = type === 'error'
            ? 'bg-rose-50 text-rose-800 border border-rose-200'
            : type === 'warning' ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-emerald-50 text-emerald-800 border border-emerald-200';
        element.className = `mb-4 rounded-xl px-4 py-3 text-sm ${style}`;
        element.textContent = message;
        element.classList.remove('hidden');
        element.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (message === 'Acesso realizado com sucesso.' && type === 'success') {
            loginSuccessMessageTimeout = setTimeout(() => {
                loginSuccessMessageTimeout = null;
                if (element.textContent !== message) return;
                element.textContent = '';
                element.classList.add('hidden');
            }, 5000);
        }
    }

    function hideMessage() {
        if (loginSuccessMessageTimeout !== null) {
            clearTimeout(loginSuccessMessageTimeout);
            loginSuccessMessageTimeout = null;
        }
        document.getElementById('app-message').classList.add('hidden');
    }

    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, character => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[character]);
    }

    function money(value) {
        return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    }

    function formatOrderDateTime(value) {
        return new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    }

    function fail(error, context) {
        console.error(context, error);
        const detail = error.code === 'PGRST205' || /Could not find the table/i.test(error.message || '')
            ? 'O banco ainda não foi preparado. Execute o arquivo supabase-setup.sql no SQL Editor do Supabase e atualize esta página.'
            : error.message || 'erro inesperado';
        showMessage(`${context}: ${detail}`, 'error');
    }

    function safely(action, context) {
        return async (...args) => {
            try {
                return await action(...args);
            } catch (error) {
                fail(error, context);
            }
        };
    }

    function isAdminEmail(email) {
        return ADMIN_EMAILS.has(String(email || '').trim().toLowerCase());
    }

    function roleIsAdmin() {
        const email = app.user?.email || app.profile?.email;
        return app.user?.app_metadata?.role === 'admin' || isAdminEmail(email);
    }

    async function initialize() {
        if (!window.supabase?.createClient) {
            showMessage('Não foi possível carregar a biblioteca do Supabase. Confira sua conexão e atualize a página.', 'error');
            return;
        }

        app.client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
        app.client.auth.onAuthStateChange((event, session) => {
            queueMicrotask(() => {
                applySession(session).catch(error => fail(error, 'Erro ao carregar sessão'));
            });
        });

        document.getElementById('auth-role-field').classList.remove('hidden');
        document.getElementById('auth-perfil').value = 'client';
        atualizarCamposCadastroAuth();
        await loadSettings();
    }

    async function loadSettings() {
        const { data, error } = await app.client.from('platform_settings').select('*').eq('id', true).maybeSingle();
        if (error) throw error;
        if (data) app.settings = data;
        carregarTarifasNoForm();
        atualizarEstimativa();
    }

    async function applySession(session) {
        if (app.user?.id !== (session?.user?.id || null)) {
            courierMapEnabled = false;
            setCourierMapVisibility(false);
        }
        stopCourierLocationTracking();
        stopClientLocationTracking();
        removeRealtimeChannel(clientOrdersChannel);
        clientOrdersChannel = null;
        removeRealtimeChannel(courierOrdersChannel);
        courierOrdersChannel = null;
        if (clientOrdersRefreshTimer) clearTimeout(clientOrdersRefreshTimer);
        clientOrdersRefreshTimer = null;
        if (courierOrdersRefreshTimer) clearTimeout(courierOrdersRefreshTimer);
        courierOrdersRefreshTimer = null;
        app.user = session?.user || null;
        app.profile = null;
        app.courier = null;
        if (app.refreshTimer) clearInterval(app.refreshTimer);
        app.refreshTimer = null;

        if (app.user) {
            const { data, error } = await app.client.from('profiles')
                .select('id, full_name, phone, email, role, account_status, block_reason')
                .eq('id', app.user.id)
                .maybeSingle();
            if (error) throw error;
            app.profile = data;
            if (!app.profile) {
                throw new Error('Perfil não encontrado. Execute o arquivo supabase-setup.sql no SQL Editor do projeto.');
            }
            if (!roleIsAdmin() && app.profile.account_status === 'blocked') {
                const reason = app.profile.block_reason ? ` Motivo: ${app.profile.block_reason}` : '';
                await app.client.auth.signOut();
                app.user = null;
                app.profile = null;
                app.courier = null;
                updateHeader();
                clearCourierDashboard();
                showMessage(`Esta conta está bloqueada e não pode acessar o sistema.${reason}`, 'error');
                return;
            }
            if (app.profile.role === 'courier' && !roleIsAdmin()) {
                await loadCourierProfile();
            }
        }

        updateHeader();
        await loadSettings();
        if (!roleIsAdmin()) carregarPedidosCliente().catch(error => fail(error, 'Erro ao carregar pedidos do parceiro'));
        if (app.profile?.role === 'client' && app.profile.account_status === 'approved' && !roleIsAdmin()) subscribeClientOrderUpdates();
        if (app.profile?.role === 'courier' && !roleIsAdmin()) {
            await switchTab('entregador');
            if (app.profile.account_status === 'approved' && app.courier?.approval_status === 'approved') {
                subscribeCourierOrderUpdates();
                app.refreshTimer = setInterval(() => {
                    Promise.all([carregarPedidosDisponiveisEntregador(), carregarEntregaAtivaEntregador()])
                        .catch(error => fail(error, 'Erro ao atualizar entregas'));
                }, 20000);
            }
        } else {
            clearCourierDashboard();
        }
        if (roleIsAdmin()) await switchTab('admin');
        else if (app.profile?.account_status === 'pending') {
            showMessage('Seu cadastro está aguardando aprovação do administrador. Você ainda não pode solicitar pedidos nem aceitar corridas.', 'warning');
        }
    }

    async function loadCourierProfile() {
        const { data, error } = await app.client.from('courier_profiles').select('*').eq('user_id', app.user.id).maybeSingle();
        if (error) throw error;
        app.courier = data;
        return data;
    }

    function updateHeader() {
        const isAdmin = roleIsAdmin();
        const role = isAdmin ? 'Administrador' : app.profile?.role === 'courier' ? 'Entregador' : 'Parceiro';
        document.body.classList.toggle('visitor-map-mode', !app.user);
        document.getElementById('current-user-name').textContent = app.profile?.full_name || app.user?.email || 'Visitante';
        document.getElementById('current-user-role').textContent = role;
        const adminSessionName = document.getElementById('admin-session-name');
        if (adminSessionName) adminSessionName.textContent = app.profile?.full_name || app.user?.email || 'Administrador';
        document.getElementById('auth-btn-label').textContent = app.user ? 'Sair' : 'Entrar';
        document.getElementById('nav-cliente').classList.toggle('hidden', isAdmin || app.profile?.role === 'courier');
        document.getElementById('nav-cliente-mobile').classList.toggle('hidden', isAdmin || app.profile?.role === 'courier');
        document.getElementById('nav-entregador').classList.toggle('hidden', isAdmin || app.profile?.role === 'client');
        document.getElementById('nav-entregador-mobile').classList.toggle('hidden', isAdmin || app.profile?.role === 'client');
        document.getElementById('nav-admin').classList.toggle('hidden', !isAdmin);
        document.getElementById('nav-admin-mobile').classList.toggle('hidden', !isAdmin);
        if (mapa) setTimeout(() => mapa.invalidateSize(), 200);
    }

    function clearCourierDashboard() {
        stopCourierLocationTracking();
        courierAvailableOffers = [];
        courierActiveOrder = null;
        courierCancelledOrders = [];
        renderCourierOffer(null);
        renderCourierDeliveryTabs();
        document.getElementById('courier-registration-required').classList.remove('hidden');
        document.getElementById('courier-dashboard').classList.add('hidden');
        document.getElementById('courier-work-area').classList.add('hidden');
        document.getElementById('courier-work-area').classList.remove('courier-live-work-area');
        courierMapEnabled = false;
        courierMapRouteKey = '';
        courierMapOrderKey = '';
        setCourierMapVisibility(false);
        setCourierAvailableOrdersVisibility(true);
    }

    function setCourierMapVisibility(visible) {
        const mapSection = document.getElementById('courier-map-section');
        if (!mapSection) return;
        mapSection.classList.toggle('hidden', !visible);
        if (visible) {
            initializeCourierMap();
            setTimeout(() => courierMap?.invalidateSize(), 200);
            requestCourierCurrentLocation();
        }
    }

    function setCourierAvailableOrdersVisibility(visible) {
        const section = document.getElementById('courier-available-orders-section');
        if (section) section.classList.toggle('hidden', !visible);
    }

    function selecionarAbaEntregador(tab) {
        if (!['cancelled', 'pending', 'scheduled'].includes(tab)) return;
        courierSelectedDeliveryTab = tab;
        document.querySelectorAll('#courier-delivery-tabs [role="tab"]').forEach(button => {
            const selected = button.dataset.deliveryTab === tab;
            button.setAttribute('aria-selected', String(selected));
            button.className = `inline-flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-1.5 py-2 text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 sm:gap-2 sm:px-2 sm:text-xs ${selected
                ? 'bg-white font-bold text-brand-700 shadow-sm'
                : 'font-semibold text-slate-600'}`;
        });
        ['cancelled', 'pending', 'scheduled'].forEach(name => {
            const panel = document.getElementById(`courier-delivery-tab-${name}`);
            if (panel) panel.classList.toggle('hidden', name !== tab);
        });
    }

    function stopScheduledOfferLocationTracking() {
        if (courierScheduledOfferLocationWatchId !== null && navigator.geolocation) {
            navigator.geolocation.clearWatch(courierScheduledOfferLocationWatchId);
        }
        courierScheduledOfferLocationWatchId = null;
        courierScheduledOfferLocation = null;
        courierScheduledOfferLocationRequested = false;
        if (courierScheduledOfferRefreshTimer !== null) {
            clearInterval(courierScheduledOfferRefreshTimer);
            courierScheduledOfferRefreshTimer = null;
        }
    }

    function updateScheduledOfferLocationTracking(shouldTrack) {
        if (!shouldTrack) {
            stopScheduledOfferLocationTracking();
            return;
        }
        if (courierScheduledOfferRefreshTimer === null) {
            courierScheduledOfferRefreshTimer = setInterval(renderCourierDeliveryTabs, 30000);
        }
        if (courierScheduledOfferLocationRequested) return;
        courierScheduledOfferLocationRequested = true;
        if (!navigator.geolocation || !isCourierGeolocationSecure()) return;

        try {
            courierScheduledOfferLocationWatchId = navigator.geolocation.watchPosition(position => {
                const coordinates = getValidCourierCoordinates(position?.coords?.latitude, position?.coords?.longitude);
                courierScheduledOfferLocation = coordinates
                    ? { coordinates, confirmedAt: Date.now() }
                    : null;
                renderCourierDeliveryTabs();
            }, () => {
                courierScheduledOfferLocation = null;
                renderCourierDeliveryTabs();
            }, {
                enableHighAccuracy: true,
                maximumAge: 5000,
                timeout: 15000
            });
        } catch (error) {
            console.warn('Não foi possível solicitar a localização para ofertas programadas.', error);
        }
    }

    function getScheduledOfferAvailability(order, now = Date.now()) {
        const scheduledPickupAt = new Date(order.scheduled_pickup_at).getTime();
        const expiresAt = new Date(order.expires_at).getTime();
        const withinTimeWindow = Number.isFinite(scheduledPickupAt)
            && Number.isFinite(expiresAt)
            && now >= scheduledPickupAt - 15 * 60 * 1000
            && now <= expiresAt;
        const pickupCoordinates = getValidCourierCoordinates(order.pickup_latitude, order.pickup_longitude);
        const locationIsFresh = courierScheduledOfferLocation
            && now - courierScheduledOfferLocation.confirmedAt <= 60 * 1000;
        const withinPickupRadius = Boolean(pickupCoordinates && locationIsFresh
            && calculateDistanceMeters(courierScheduledOfferLocation.coordinates, pickupCoordinates) <= 2000);

        let notice = '';
        if (!withinTimeWindow) {
            notice = Number.isFinite(expiresAt) && now > expiresAt
                ? 'O prazo para aceite encerrou.'
                : 'Disponível perto do horário da coleta.';
        } else if (!pickupCoordinates) {
            notice = 'Não foi possível verificar as coordenadas da coleta.';
        } else if (!locationIsFresh) {
            notice = 'Ative a localização para verificar a distância da coleta.';
        } else if (!withinPickupRadius) {
            notice = 'Disponível a até 2 km da coleta.';
        }

        return { canAccept: withinTimeWindow && withinPickupRadius, notice };
    }

    function summarizeScheduledOfferText(value, maxLength) {
        const text = String(value || '').trim();
        return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
    }

    function renderCourierDeliveryTabs() {
        const immediateOrders = courierAvailableOffers.filter(order => !order.is_scheduled);
        const scheduledOrders = courierAvailableOffers.filter(order => order.is_scheduled);
        const cancelledContainer = document.getElementById('container-pedidos-cancelados');
        const immediateContainer = document.getElementById('container-pedidos-disponiveis');
        const scheduledContainer = document.getElementById('container-pedidos-programados');
        if (!cancelledContainer || !immediateContainer || !scheduledContainer) return;

        const activeIsScheduled = Boolean(courierActiveOrder?.is_scheduled);
        const pendingCount = immediateOrders.length + (courierActiveOrder && !activeIsScheduled ? 1 : 0);
        const scheduledCount = scheduledOrders.length + (activeIsScheduled ? 1 : 0);
        document.getElementById('courier-tab-cancelled-count').textContent = String(courierCancelledOrders.length);
        document.getElementById('courier-tab-pending-count').textContent = String(pendingCount);
        document.getElementById('courier-tab-scheduled-count').textContent = String(scheduledCount);
        document.getElementById('badge-count-disponiveis').textContent = String(immediateOrders.length);
        document.getElementById('badge-count-programadas').textContent = String(scheduledOrders.length);
        document.getElementById('courier-pending-active-hint').classList.toggle('hidden', !activeIsScheduled);
        updateScheduledOfferLocationTracking(scheduledOrders.length > 0 && app.courier?.is_online);

        const renderOffers = (orders, isScheduled) => orders.length ? orders.map(order => {
            if (isScheduled) {
                const availability = getScheduledOfferAvailability(order);
                const pickupAddress = summarizeScheduledOfferText(order.pickup_address, 90);
                const observation = summarizeScheduledOfferText(order.notes || order.description, 80);
                return `
            <article class="rounded-xl border border-violet-200 bg-white p-3 shadow-sm space-y-2">
                <div class="flex items-start justify-between gap-2">
                    <strong class="text-sm text-brand-700">Pedido ${escapeHtml(order.id.slice(0, 8).toUpperCase())}</strong>
                    <strong class="text-xl font-black leading-tight text-emerald-700">${money(order.courier_amount)}</strong>
                </div>
                <div class="flex flex-wrap gap-x-3 gap-y-1 rounded-lg bg-violet-50 px-2.5 py-2 text-[11px] text-violet-900">
                    <p><strong>Coleta agendada:</strong> ${escapeHtml(formatOrderDateTime(order.scheduled_pickup_at))}</p>
                    <p><strong>Expira:</strong> ${escapeHtml(formatOrderDateTime(order.expires_at))}</p>
                </div>
                <p class="text-xs leading-relaxed text-slate-600"><strong>Coleta:</strong> ${escapeHtml(pickupAddress || 'Endereço não informado')}</p>
                <p class="text-xs leading-relaxed text-slate-600"><strong>Obs:</strong> ${Number(order.distance_km).toLocaleString('pt-BR')} km${observation ? ` · ${escapeHtml(observation)}` : ''}</p>
                <div class="flex gap-2 pt-0.5">
                    ${availability.canAccept ? `<button data-accept-id="${escapeHtml(order.id)}" ${courierActiveOrder || !app.courier?.is_online ? 'disabled' : ''} class="flex-1 rounded-lg bg-emerald-600 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">Aceitar</button>` : `<p class="flex-1 self-center text-[11px] text-slate-500">${escapeHtml(availability.notice)}</p>`}
                    <button data-reject-id="${escapeHtml(order.id)}" class="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600">Recusar</button>
                </div>
            </article>
        `;
            }
            return `
            <article class="rounded-xl border ${isScheduled ? 'border-violet-200' : 'border-slate-200'} bg-white p-4 shadow-sm space-y-2">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <strong class="text-sm text-brand-600">Pedido ${escapeHtml(order.id.slice(0, 8).toUpperCase())}</strong>
                    <strong class="text-lg font-black text-emerald-700">${money(order.courier_amount)}</strong>
                </div>
                ${isScheduled ? `<div class="rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs text-violet-900"><strong class="inline-flex items-center gap-1"><i class="fa-solid fa-calendar-check"></i> Entrega Programada</strong><p class="mt-1"><strong>Coleta marcada:</strong> ${escapeHtml(formatOrderDateTime(order.scheduled_pickup_at))}</p><p><strong>Limite para aceite:</strong> ${escapeHtml(formatOrderDateTime(order.expires_at))}</p></div>` : ''}
                <p class="text-xs leading-relaxed text-slate-600"><strong>Coleta:</strong> ${escapeHtml(order.pickup_address)}</p>
                <p class="text-xs leading-relaxed text-slate-600"><strong>Entrega:</strong> ${escapeHtml(order.dropoff_address)}</p>
                <p class="text-xs text-slate-600"><strong>Distância:</strong> ${Number(order.distance_km).toLocaleString('pt-BR')} km · ${order.vehicle_type === 'motorcycle' ? 'Motocicleta' : 'Bicicleta'}</p>
                <p class="text-xs text-slate-600"><strong>Produto:</strong> ${escapeHtml(order.description)}</p>
                ${order.notes ? `<p class="text-xs text-slate-600"><strong>Observações:</strong> ${escapeHtml(order.notes)}</p>` : ''}
                <div class="flex gap-2 pt-1">
                    <button data-accept-id="${escapeHtml(order.id)}" ${courierActiveOrder || !app.courier?.is_online ? 'disabled' : ''} class="flex-1 rounded-lg bg-emerald-600 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">Aceitar</button>
                    <button data-reject-id="${escapeHtml(order.id)}" class="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600">Recusar</button>
                </div>
            </article>
        `;
        }).join('') : `<p class="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">${isScheduled ? 'Nenhuma entrega programada disponível no momento.' : app.courier?.is_online ? 'Nenhuma solicitação imediata disponível no momento.' : 'Fique online para receber solicitações.'}</p>`;

        immediateContainer.innerHTML = renderOffers(immediateOrders, false);
        scheduledContainer.innerHTML = renderOffers(scheduledOrders, true);
        cancelledContainer.innerHTML = courierCancelledOrders.length ? courierCancelledOrders.map(order => `
            <article class="rounded-xl border border-rose-100 bg-white p-4 shadow-sm space-y-2">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <strong class="text-sm text-slate-800">Pedido ${escapeHtml(order.id.slice(0, 8).toUpperCase())}</strong>
                    <span class="rounded-full bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700">${escapeHtml(STATUS_LABELS[order.status] || order.status)}</span>
                    <strong class="text-sm text-slate-700">${money(order.courier_amount)}</strong>
                </div>
                ${order.is_scheduled ? `<p class="text-xs font-semibold text-violet-700">Entrega programada · coleta ${escapeHtml(formatOrderDateTime(order.scheduled_pickup_at))} · limite ${escapeHtml(formatOrderDateTime(order.expires_at))}</p>` : ''}
                <p class="text-xs text-slate-600"><strong>Coleta:</strong> ${escapeHtml(order.pickup_address)}</p>
                <p class="text-xs text-slate-600"><strong>Entrega:</strong> ${escapeHtml(order.dropoff_address)}</p>
                <p class="text-xs text-slate-600"><strong>Distância:</strong> ${Number(order.distance_km).toLocaleString('pt-BR')} km · ${escapeHtml(order.description)}</p>
                ${order.notes ? `<p class="text-xs text-slate-600"><strong>Observações:</strong> ${escapeHtml(order.notes)}</p>` : ''}
            </article>
        `).join('') : '<p class="rounded-xl bg-slate-50 p-4 text-sm text-slate-500">Nenhuma entrega cancelada ou expirada vinculada à sua conta.</p>';

        immediateContainer.querySelectorAll('[data-accept-id]').forEach(button => {
            button.addEventListener('click', () => aceitarPedido(button.dataset.acceptId));
        });
        scheduledContainer.querySelectorAll('[data-accept-id]').forEach(button => {
            button.addEventListener('click', () => aceitarPedido(button.dataset.acceptId));
        });
        immediateContainer.querySelectorAll('[data-reject-id]').forEach(button => {
            button.addEventListener('click', () => recusarPedido(button.dataset.rejectId));
        });
        scheduledContainer.querySelectorAll('[data-reject-id]').forEach(button => {
            button.addEventListener('click', () => recusarPedido(button.dataset.rejectId));
        });
    }

    function atualizarBotaoStatusEntregador(isOnline, label) {
        const online = Boolean(isOnline);
        const statusButton = document.getElementById('courier-bottom-status-button');
        const statusLabel = document.getElementById('courier-bottom-status');
        const statusText = label || (online ? 'Livre' : 'Offline');
        if (statusLabel) statusLabel.textContent = statusText;
        if (!statusButton) return;

        const allColorClasses = [
            'bg-brand-600', 'hover:bg-brand-700',
            'bg-emerald-600', 'hover:bg-emerald-700',
            'bg-rose-600', 'hover:bg-rose-700'
        ];
        const statusColorClasses = statusText === 'Em entrega'
            ? ['bg-brand-600', 'hover:bg-brand-700']
            : online ? ['bg-emerald-600', 'hover:bg-emerald-700'] : ['bg-rose-600', 'hover:bg-rose-700'];
        statusButton.classList.remove(...allColorClasses);
        statusButton.classList.add(...statusColorClasses);
    }

    function playCourierOfferBellTone() {
        const context = courierOfferAudioContext;
        if (!context || context.state !== 'running') return;

        [880, 660].forEach((frequency, index) => {
            const startAt = context.currentTime + index * 0.22;
            const oscillator = context.createOscillator();
            const volume = context.createGain();
            oscillator.type = 'sine';
            oscillator.frequency.setValueAtTime(frequency, startAt);
            volume.gain.setValueAtTime(0.0001, startAt);
            volume.gain.exponentialRampToValueAtTime(0.16, startAt + 0.025);
            volume.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.22);
            oscillator.connect(volume);
            volume.connect(context.destination);
            oscillator.start(startAt);
            oscillator.stop(startAt + 0.24);
        });
    }

    function playPendingCourierOfferBell() {
        const orderId = pendingCourierOfferBellId;
        pendingCourierOfferBellId = null;
        if (orderId && courierOfferCountdown?.orderId === orderId && !courierOfferCountdown.finished) {
            playCourierOfferBellTone();
        }
    }

    function prepareCourierOfferAudio() {
        const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextConstructor) {
            if (!courierOfferAudioSupportWarned) {
                console.warn('Este navegador não oferece suporte ao alerta sonoro de ofertas.');
                courierOfferAudioSupportWarned = true;
            }
            return;
        }

        if (!courierOfferAudioContext || courierOfferAudioContext.state === 'closed') {
            try {
                courierOfferAudioContext = new AudioContextConstructor();
            } catch (error) {
                console.warn('Não foi possível preparar o áudio das ofertas.', error);
                return;
            }
        }
        if (courierOfferAudioContext.state === 'running') {
            playPendingCourierOfferBell();
            return;
        }
        if (courierOfferAudioResumePending) return;

        courierOfferAudioResumePending = true;
        courierOfferAudioContext.resume()
            .then(() => {
                if (courierOfferAudioContext.state === 'running') playPendingCourierOfferBell();
            })
            .catch(error => console.warn('Não foi possível ativar o áudio das ofertas.', error))
            .finally(() => {
                courierOfferAudioResumePending = false;
            });
    }

    function ringCourierOffer(orderId) {
        if (!orderId || courierRungOfferIds.has(orderId)) return;
        courierRungOfferIds.add(orderId);
        if (courierOfferAudioContext?.state === 'running') {
            playCourierOfferBellTone();
            return;
        }
        pendingCourierOfferBellId = orderId;
    }

    function stopCourierOfferCountdown(orderId) {
        if (!courierOfferCountdown || (orderId && courierOfferCountdown.orderId !== orderId)) return;
        if (courierOfferCountdown.interval) clearInterval(courierOfferCountdown.interval);
        courierOfferCountdown.interval = null;
        courierOfferCountdown.finished = true;
    }

    function updateCourierOfferCountdown(countdown) {
        if (courierOfferCountdown !== countdown) return;
        const remainingMs = countdown.deadline - Date.now();
        const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
        const counter = document.getElementById('courier-offer-countdown');
        const progress = document.querySelector('.courier-offer-progress');
        if (counter) counter.textContent = `${seconds}s`;
        if (progress) progress.style.setProperty('--offer-progress', `${Math.max(0, remainingMs / 10000) * 100}%`);

        if (remainingMs <= 0 && !countdown.finished) {
            stopCourierOfferCountdown(countdown.orderId);
            window.recusarPedido(countdown.orderId);
        }
    }

    function startCourierOfferCountdown(orderId) {
        if (courierOfferCountdown?.orderId === orderId) return;
        stopCourierOfferCountdown();
        courierOfferCountdown = {
            orderId,
            deadline: Date.now() + 10000,
            interval: null,
            finished: false
        };
        const countdown = courierOfferCountdown;
        updateCourierOfferCountdown(countdown);
        countdown.interval = setInterval(() => updateCourierOfferCountdown(countdown), 100);
        ringCourierOffer(orderId);
    }

    function renderCourierOffer(order) {
        const offerCard = document.getElementById('courier-offer-card');
        const historyPanel = document.getElementById('courier-delivery-history-panel');
        if (!offerCard || !historyPanel) return;

        const hasOffer = Boolean(order);
        offerCard.classList.toggle('hidden', !hasOffer);
        historyPanel.classList.remove('hidden');
        if (!hasOffer) {
            stopCourierOfferCountdown();
            courierOfferCountdown = null;
            return;
        }

        const distance = Number(order.distance_km);
        const scheduledInfo = document.getElementById('courier-offer-scheduled-info');
        const isScheduled = Boolean(order.is_scheduled);
        document.getElementById('courier-offer-amount').textContent = money(order.courier_amount);
        document.getElementById('courier-offer-distance').textContent = `${Number.isFinite(distance) ? distance.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'} km`;
        document.getElementById('courier-offer-pickup-name').textContent = 'Ponto de coleta';
        document.getElementById('courier-offer-pickup-address').textContent = order.pickup_address;
        document.getElementById('courier-offer-dropoff-address').textContent = order.dropoff_address;
        document.getElementById('courier-offer-vehicle').textContent = order.vehicle_type === 'bicycle' ? 'Bicicleta' : 'Motocicleta';
        document.getElementById('courier-offer-id').textContent = `#${order.id}`;
        scheduledInfo.classList.toggle('hidden', !isScheduled);
        if (isScheduled) {
            document.getElementById('courier-offer-scheduled-pickup').textContent = formatOrderDateTime(order.scheduled_pickup_at);
            document.getElementById('courier-offer-scheduled-expiry').textContent = formatOrderDateTime(order.expires_at);
            document.getElementById('courier-offer-countdown').textContent = '—';
            document.getElementById('courier-offer-availability-label').textContent = 'até expirar';
            stopCourierOfferCountdown();
            courierOfferCountdown = {
                orderId: order.id,
                deadline: new Date(order.expires_at).getTime(),
                interval: null,
                finished: false
            };
            ringCourierOffer(order.id);
        } else {
            document.getElementById('courier-offer-availability-label').textContent = 'disponível';
        }
        document.getElementById('courier-offer-accept').onclick = () => {
            stopCourierOfferCountdown(order.id);
            window.aceitarPedido(order.id);
        };
        document.getElementById('courier-offer-reject').onclick = () => {
            stopCourierOfferCountdown(order.id);
            window.recusarPedido(order.id);
        };
        if (!isScheduled) startCourierOfferCountdown(order.id);
    }

    function showNextCourierOffer() {
        const hasActiveDelivery = Boolean(document.querySelector('#container-entrega-ativa [data-next-status]'));
        renderCourierOffer(hasActiveDelivery ? null : courierAvailableOffers[0] || null);
    }

    function initializeCourierMap() {
        if (courierMap) return;
        if (!window.L) throw new Error('O mapa não pôde ser carregado.');
        courierMap = window.L.map('courier-map').setView(COURIER_DEFAULT_MAP_CENTER, 13);
        window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
            maxZoom: 19
        }).addTo(courierMap);
    }

    function getValidCourierCoordinates(latitude, longitude) {
        if (latitude === null || latitude === undefined || latitude === ''
            || longitude === null || longitude === undefined || longitude === '') return null;
        const lat = Number(latitude);
        const lon = Number(longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
        return [lat, lon];
    }

    function calculateDistanceMeters(firstCoordinates, secondCoordinates) {
        const toRadians = degrees => degrees * Math.PI / 180;
        const [firstLatitude, firstLongitude] = firstCoordinates.map(toRadians);
        const [secondLatitude, secondLongitude] = secondCoordinates.map(toRadians);
        const latitudeDifference = secondLatitude - firstLatitude;
        const longitudeDifference = secondLongitude - firstLongitude;
        const haversine = Math.sin(latitudeDifference / 2) ** 2
            + Math.cos(firstLatitude) * Math.cos(secondLatitude) * Math.sin(longitudeDifference / 2) ** 2;
        const normalizedHaversine = Math.min(1, Math.max(0, haversine));
        return 6371000 * 2 * Math.atan2(Math.sqrt(normalizedHaversine), Math.sqrt(1 - normalizedHaversine));
    }

    function captureDeliveryGps() {
        return new Promise(resolve => {
            const unavailable = { status: 'unavailable', latitude: null, longitude: null, confirmedAt: null };
            if (!navigator.geolocation?.getCurrentPosition) {
                resolve(unavailable);
                return;
            }
            try {
                navigator.geolocation.getCurrentPosition(position => {
                    const coordinates = getValidCourierCoordinates(position?.coords?.latitude, position?.coords?.longitude);
                    if (!coordinates) {
                        resolve(unavailable);
                        return;
                    }
                    resolve({
                        status: 'confirmed',
                        latitude: coordinates[0],
                        longitude: coordinates[1],
                        confirmedAt: new Date(Number.isFinite(position.timestamp) ? position.timestamp : Date.now()).toISOString()
                    });
                }, () => resolve(unavailable), {
                    enableHighAccuracy: true,
                    timeout: 10000,
                    maximumAge: 0
                });
            } catch (error) {
                console.warn('Não foi possível solicitar a localização GPS para concluir a entrega.', error);
                resolve(unavailable);
            }
        });
    }

    function isDeliveryGpsRpcUnavailable(error) {
        const message = String(error?.message || '');
        return error?.code === 'PGRST202'
            || (/complete_delivery_with_gps/i.test(message) && /(schema cache|could not find|does not exist)/i.test(message));
    }

    function withCourierGeocodingLocality(address) {
        const addressText = String(address || '').trim();
        if (!addressText) return '';
        const normalizedAddress = addressText.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        return /matoes do norte\s*[-,]\s*ma\b/.test(normalizedAddress)
            ? addressText
            : `${addressText}, ${COURIER_GEOCODING_LOCALITY}`;
    }

    async function geocodeCourierAddress(address) {
        const query = withCourierGeocodingLocality(address);
        if (!query) return null;
        const wait = Math.max(0, 1000 - (Date.now() - lastCourierGeocodeAt));
        if (wait) await new Promise(resolve => setTimeout(resolve, wait));
        lastCourierGeocodeAt = Date.now();
        const response = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`, {
            headers: { Accept: 'application/json' }
        });
        if (!response.ok) throw new Error(`A busca do endereço falhou (HTTP ${response.status}).`);
        const results = await response.json();
        if (!Array.isArray(results) || !results.length) return null;
        return getValidCourierCoordinates(results[0].lat, results[0].lon);
    }

    function buildGoogleMapsDirectionsUrl(order) {
        const origin = withCourierGeocodingLocality(order.pickup_address);
        const destination = withCourierGeocodingLocality(order.dropoff_address);
        const travelMode = order.vehicle_type === 'bicycle' ? 'bicycling' : 'driving';
        return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&travelmode=${travelMode}`;
    }

    async function atualizarMapaEntregaEntregador(order) {
        const status = document.getElementById('courier-map-status');

        if (!order) {
            setCourierMapVisibility(courierMapEnabled);
            courierMapRouteKey = '';
            courierMapOrderKey = '';
            [courierPickupMarker, courierDropoffMarker, courierRouteLine].forEach(layer => {
                if (layer && courierMap) courierMap.removeLayer(layer);
            });
            courierPickupMarker = null;
            courierDropoffMarker = null;
            courierRouteLine = null;
            status.textContent = 'Mapa pronto. Aguardando a localização do GPS.';
            return;
        }

        setCourierMapVisibility(courierMapEnabled);
        initializeCourierMap();
        const orderKey = `${order.id}|${order.pickup_address}|${order.dropoff_address}|${order.pickup_latitude}|${order.pickup_longitude}|${order.dropoff_latitude}|${order.dropoff_longitude}`;
        if (orderKey === courierMapOrderKey) return;
        status.textContent = 'Localizando automaticamente os endereços da coleta e da entrega...';

        [courierPickupMarker, courierDropoffMarker, courierRouteLine].forEach(layer => {
            if (layer) courierMap.removeLayer(layer);
        });
        courierPickupMarker = null;
        courierDropoffMarker = null;
        courierRouteLine = null;

        let pickupCoordinates = getValidCourierCoordinates(order.pickup_latitude, order.pickup_longitude);
        let dropoffCoordinates = getValidCourierCoordinates(order.dropoff_latitude, order.dropoff_longitude);
        let pickupGeocoded = false;
        let dropoffGeocoded = false;
        const geocodingErrors = [];
        try {
            const coordinates = await geocodeCourierAddress(order.pickup_address);
            if (coordinates) {
                pickupCoordinates = coordinates;
                pickupGeocoded = true;
            }
        } catch (error) {
            geocodingErrors.push(error);
            console.error('Não foi possível localizar automaticamente o endereço de coleta.', error);
        }
        try {
            const coordinates = await geocodeCourierAddress(order.dropoff_address);
            if (coordinates) {
                dropoffCoordinates = coordinates;
                dropoffGeocoded = true;
            }
        } catch (error) {
            geocodingErrors.push(error);
            console.error('Não foi possível localizar automaticamente o endereço de entrega.', error);
        }

        const routeKey = `${orderKey}|${pickupCoordinates?.join(',') || ''}|${dropoffCoordinates?.join(',') || ''}`;
        const points = [pickupCoordinates, dropoffCoordinates].filter(Boolean);
        if (routeKey === courierMapRouteKey) {
            courierMapOrderKey = orderKey;
            return;
        }
        courierMapRouteKey = routeKey;
        courierMapOrderKey = orderKey;
        const createAddressPopup = label => {
            const popup = document.createElement('span');
            popup.textContent = `${label}: ${order[label === 'Coleta' ? 'pickup_address' : 'dropoff_address']}`;
            return popup;
        };
        if (pickupCoordinates) {
            courierPickupMarker = window.L.marker(pickupCoordinates).addTo(courierMap)
                .bindPopup(createAddressPopup('Coleta'));
        }
        if (dropoffCoordinates) {
            courierDropoffMarker = window.L.marker(dropoffCoordinates).addTo(courierMap)
                .bindPopup(createAddressPopup('Destino'));
        }
        if (pickupCoordinates && dropoffCoordinates) {
            courierRouteLine = window.L.polyline([pickupCoordinates, dropoffCoordinates], {
                color: '#0284c7',
                weight: 4,
                dashArray: '6, 8'
            }).addTo(courierMap);
        }
        const targetCoordinates = dropoffCoordinates || pickupCoordinates;
        if (targetCoordinates) courierMap.setView(targetCoordinates, 15);
        if (!points.length) {
            status.textContent = geocodingErrors.length
                ? `Não foi possível localizar os endereços no mapa. Coleta: ${order.pickup_address} · Destino: ${order.dropoff_address}`
                : 'Não foi possível encontrar esses endereços no mapa. Confira os endereços informados pelo parceiro.';
            return;
        }
        const routeStatus = pickupCoordinates && dropoffCoordinates
            ? 'Coleta e destino localizados automaticamente; rota exibida no mapa.'
            : pickupCoordinates
                ? 'Coleta localizada; não foi possível localizar o destino no mapa.'
                : 'Destino localizado; não foi possível localizar a coleta no mapa.';
        const usedStoredCoordinates = geocodingErrors.length > 0
            && ((pickupCoordinates && !pickupGeocoded) || (dropoffCoordinates && !dropoffGeocoded));
        status.textContent = usedStoredCoordinates
            ? `${routeStatus} Um endereço usou as coordenadas já salvas no pedido.`
            : geocodingErrors.length
                ? `${routeStatus} Não foi possível consultar um dos endereços.`
                : routeStatus;
    }

    function removeRealtimeChannel(channel) {
        if (!channel || !app.client) return;
        app.client.removeChannel(channel).then(status => {
            if (status !== 'ok') console.error('Não foi possível encerrar o canal Realtime.', status);
        }).catch(error => console.error('Não foi possível encerrar o canal Realtime.', error));
    }

    function stopCourierLocationTracking() {
        if (courierLocationWatchId !== null && navigator.geolocation) {
            navigator.geolocation.clearWatch(courierLocationWatchId);
        }
        courierLocationWatchId = null;
        courierTrackingOrderId = null;
        courierLocationSyncUnavailableOrderId = null;
        courierLocationLastSentAt = 0;
    }

    function stopClientLocationTracking() {
        removeRealtimeChannel(clientLocationChannel);
        clientLocationChannel = null;
        clientTrackingOrderId = null;
        clientTrackingVehicleType = null;
        clientLocationUpdatedAt = 0;
        if (clientCourierMarker && typeof mapa !== 'undefined' && mapa) mapa.removeLayer(clientCourierMarker);
        clientCourierMarker = null;
        setClientTrackingStatus('Quando um entregador aceitar sua entrega, acompanhe a localização em tempo real.');
    }

    function setClientTrackingStatus(message, isError) {
        const status = document.getElementById('client-tracking-status');
        if (!status) return;
        status.className = `text-xs mt-2 ${isError ? 'text-rose-700' : 'text-slate-500'}`;
        status.textContent = message;
    }

    function isCourierLocationTableUnavailable(error) {
        return error?.code === 'PGRST205'
            || error?.code === '42P01'
            || /could not find the table.*courier_locations|relation .*courier_locations.* does not exist/i.test(error?.message || '');
    }

    function createCourierMarkerIcon(vehicleType) {
        const iconHtml = vehicleType === 'bicycle'
            ? '<i class="fa-solid fa-bicycle" aria-label="Entregador em bicicleta" style="font-size:26px;line-height:44px;color:#0c4a6e"></i>'
            : '<svg width="44" height="44" viewBox="0 0 64 64" aria-label="Entregador em motocicleta"><use href="#duck-moto-icon"></use></svg>';
        return window.L.divIcon({
            className: 'duck-moto-marker',
            html: iconHtml,
            iconSize: [48, 48],
            iconAnchor: [24, 24]
        });
    }

    function moveMarkerSmoothly(marker, coordinates) {
        const previousAnimation = markerAnimations.get(marker);
        if (previousAnimation) window.cancelAnimationFrame(previousAnimation.frameId);

        const start = marker.getLatLng();
        const startedAt = performance.now();
        const duration = 700;
        const animation = { frameId: 0 };
        markerAnimations.set(marker, animation);

        function animate(now) {
            const progress = Math.min((now - startedAt) / duration, 1);
            const easedProgress = progress * (2 - progress);
            marker.setLatLng([
                start.lat + (coordinates[0] - start.lat) * easedProgress,
                start.lng + (coordinates[1] - start.lng) * easedProgress
            ]);
            if (progress < 1) animation.frameId = window.requestAnimationFrame(animate);
            else markerAnimations.delete(marker);
        }

        animation.frameId = window.requestAnimationFrame(animate);
    }

    function updateCourierMapLocation(coordinates, centerMap = false) {
        if (!courierMap) return;
        if (!courierLocationMarker) {
            courierLocationMarker = window.L.marker(coordinates, { icon: createCourierMarkerIcon(app.courier?.vehicle_type), zIndexOffset: 1000 })
                .addTo(courierMap)
                .bindPopup('Sua localização atual');
        } else if (centerMap) {
            courierLocationMarker.setLatLng(coordinates);
        } else {
            moveMarkerSmoothly(courierLocationMarker, coordinates);
        }
        if (centerMap && !courierPickupMarker && !courierDropoffMarker) courierMap.setView(coordinates, 16);
        else if (!courierRouteLine) courierMap.panTo(coordinates, { animate: true, duration: 0.5 });
    }

    function isCourierGeolocationSecure() {
        return window.location.protocol !== 'file:' && window.isSecureContext !== false;
    }

    function requestCourierCurrentLocation() {
        if (!courierMap) return;
        if (!navigator.geolocation || !isCourierGeolocationSecure()) {
            if (!courierPickupMarker && !courierDropoffMarker) courierMap.setView(COURIER_DEFAULT_MAP_CENTER, 13);
            setCourierTrackingStatus(
                window.location.protocol === 'file:'
                    ? 'Para localizar você, abra o sistema por HTTPS ou localhost e permita o acesso à localização. O mapa está usando a região padrão.'
                    : 'Permita o acesso à localização em um navegador compatível com HTTPS. O mapa está usando a região padrão.',
                true
            );
            return;
        }
        if (Date.now() - courierLocationRequestedAt < 15000) return;
        if (courierLocationRequestPromise) return courierLocationRequestPromise;

        courierLocationRequestedAt = Date.now();
        setCourierTrackingStatus('Obtendo sua localização atual…');
        courierLocationRequestPromise = new Promise(resolve => {
            const useDefaultCenter = message => {
                if (!courierPickupMarker && !courierDropoffMarker) courierMap.setView(COURIER_DEFAULT_MAP_CENTER, 13);
                if (courierLocationMarker) courierMap.removeLayer(courierLocationMarker);
                courierLocationMarker = null;
                setCourierTrackingStatus(`${message} O mapa está usando a região padrão.`, true);
                resolve();
            };
            try {
                navigator.geolocation.getCurrentPosition(position => {
                    const coordinates = [position.coords.latitude, position.coords.longitude];
                    updateCourierMapLocation(coordinates, true);
                    setCourierTrackingStatus('Sua localização atual foi identificada e o mapa foi centralizado.');
                    resolve();
                }, error => {
                    const messages = {
                        1: 'A permissão de localização foi negada. Autorize o acesso ao GPS para mostrar sua posição.',
                        2: 'Não foi possível determinar sua localização. Verifique o sinal do GPS.',
                        3: 'A localização demorou para responder. Verifique o GPS e tente novamente.'
                    };
                    useDefaultCenter(messages[error.code] || 'Não foi possível obter sua localização.');
                }, {
                    enableHighAccuracy: true,
                    maximumAge: 5000,
                    timeout: 15000
                });
            } catch (error) {
                console.error('Não foi possível solicitar a localização atual do entregador.', error);
                useDefaultCenter('Não foi possível acessar a localização. Verifique a permissão do navegador.');
            }
        }).finally(() => {
            courierLocationRequestPromise = null;
        });
        return courierLocationRequestPromise;
    }

    function setCourierTrackingStatus(message, isError) {
        const status = document.getElementById('courier-map-status');
        if (!status) return;
        status.className = `text-sm mb-4 ${isError ? 'text-rose-700' : 'text-slate-500'}`;
        status.textContent = message;
    }

    function isCourierLocationRpcUnavailable(error) {
        return error?.code === 'PGRST202'
            || /could not find (the )?function.*update_courier_location|update_courier_location.*schema cache/i.test(error?.message || '');
    }

    async function publishCourierLocation(orderId, coordinates) {
        const { error } = await app.client.rpc('update_courier_location', {
            p_order_id: orderId,
            p_latitude: coordinates.latitude,
            p_longitude: coordinates.longitude,
            p_accuracy_m: Number.isFinite(coordinates.accuracy) ? coordinates.accuracy : null,
            p_heading: Number.isFinite(coordinates.heading) ? coordinates.heading : null,
            p_speed_mps: Number.isFinite(coordinates.speed) ? coordinates.speed : null
        });
        if (error) throw error;
    }

    function startCourierLocationTracking(order) {
        if (!app.user || app.profile?.role !== 'courier' || order.courier_id !== app.user.id
            || !ACTIVE_STATUSES.includes(order.status)) {
            stopCourierLocationTracking();
            return;
        }
        if (courierTrackingOrderId === order.id && courierLocationWatchId !== null) return;

        stopCourierLocationTracking();
        courierTrackingOrderId = order.id;
        if (!navigator.geolocation || !isCourierGeolocationSecure()) {
            setCourierTrackingStatus(
                window.location.protocol === 'file:'
                    ? 'Abra o sistema por HTTPS ou localhost e permita o acesso à localização para compartilhar o GPS.'
                    : 'Este navegador não disponibiliza geolocalização segura. Use HTTPS e permita o acesso ao GPS.',
                true
            );
            return;
        }

        setCourierTrackingStatus('Aguardando permissão e sinal do GPS para compartilhar sua localização…');
        try {
            courierLocationWatchId = navigator.geolocation.watchPosition(position => {
                if (courierTrackingOrderId !== order.id) return;
                const coordinates = {
                    latitude: position.coords.latitude,
                    longitude: position.coords.longitude,
                    accuracy: position.coords.accuracy,
                    heading: position.coords.heading,
                    speed: position.coords.speed
                };
                updateCourierMapLocation([coordinates.latitude, coordinates.longitude]);
                const precision = Number.isFinite(coordinates.accuracy)
                    ? ` · precisão ±${Math.round(coordinates.accuracy)} m`
                    : '';
                setCourierTrackingStatus(`GPS ativo · compartilhando localização${precision}. Mantenha esta tela aberta.`);

                const now = Date.now();
                if (courierLocationSyncUnavailableOrderId === order.id || now - courierLocationLastSentAt < 3000) return;
                courierLocationLastSentAt = now;
                publishCourierLocation(order.id, coordinates).catch(error => {
                    if (courierTrackingOrderId !== order.id) return;
                    if (isCourierLocationRpcUnavailable(error)) {
                        courierLocationSyncUnavailableOrderId = order.id;
                        setCourierTrackingStatus('O GPS está ativo neste aparelho, mas a sincronização ainda não foi configurada no Supabase. Execute o bloco de localização do arquivo supabase-setup.sql no SQL Editor e atualize a página.', true);
                        console.error('A função update_courier_location não está disponível no Supabase.', error);
                        return;
                    }
                    setCourierTrackingStatus('GPS ativo, mas não foi possível sincronizar a posição com o parceiro.', true);
                    fail(error, 'Não foi possível sincronizar a localização do entregador');
                });
            }, error => {
                const reasons = {
                    1: 'Permissão de localização negada. Autorize o GPS nas configurações do navegador.',
                    2: 'Não foi possível determinar sua posição. Verifique o sinal do GPS.',
                    3: 'A solicitação de localização expirou. Verifique o GPS e mantenha esta tela aberta.'
                };
                setCourierTrackingStatus(reasons[error.code] || `Erro de geolocalização: ${error.message}`, true);
            }, {
                enableHighAccuracy: true,
                maximumAge: 5000,
                timeout: 15000
            });
        } catch (error) {
            courierLocationWatchId = null;
            setCourierTrackingStatus('Não foi possível iniciar o GPS. Verifique a permissão de localização do navegador.', true);
            fail(error, 'Não foi possível iniciar o GPS do entregador');
        }
    }

    function applyClientCourierLocation(location) {
        if (!location || location.order_id !== clientTrackingOrderId) return;
        const timestamp = Date.parse(location.updated_at);
        if (Number.isFinite(timestamp) && timestamp < clientLocationUpdatedAt) return;
        if (Number.isFinite(timestamp)) clientLocationUpdatedAt = timestamp;

        const coordinates = [Number(location.latitude), Number(location.longitude)];
        if (!coordinates.every(Number.isFinite) || typeof mapa === 'undefined' || !mapa) return;
        if (!clientCourierMarker) {
            clientCourierMarker = window.L.marker(coordinates, { icon: createCourierMarkerIcon(clientTrackingVehicleType), zIndexOffset: 1000 })
                .addTo(mapa)
                .bindPopup('Entregador em tempo real');
        } else {
            moveMarkerSmoothly(clientCourierMarker, coordinates);
        }
        mapa.panTo(coordinates, { animate: true, duration: 0.5 });
        const updatedAt = Number.isFinite(timestamp) ? new Date(timestamp).toLocaleTimeString('pt-BR') : 'agora';
        setClientTrackingStatus(`Entregador localizado · última atualização às ${updatedAt}.`);
    }

    async function startClientLocationTracking(order) {
        if (clientTrackingOrderId === order.id) return;
        stopClientLocationTracking();
        clientTrackingOrderId = order.id;
        clientTrackingVehicleType = order.vehicle_type;
        setClientTrackingStatus('Entrega aceita. Aguardando a primeira localização do entregador…');

        clientLocationChannel = app.client.channel(`client-location-${order.id}`)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'courier_locations',
                filter: `order_id=eq.${order.id}`
            }, payload => applyClientCourierLocation(payload.new))
            .subscribe((status, error) => {
                if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                    setClientTrackingStatus('A localização ainda não está disponível. O acompanhamento será atualizado quando o GPS do entregador estiver conectado.', false);
                    if (error) console.error('Falha no canal Realtime da localização do entregador.', error);
                }
            });

        const { data, error } = await app.client.from('courier_locations')
            .select('order_id, latitude, longitude, updated_at')
            .eq('order_id', order.id)
            .maybeSingle();
        if (error && clientTrackingOrderId === order.id) {
            if (isCourierLocationTableUnavailable(error)) {
                console.error('A tabela courier_locations ainda não está disponível no Supabase.', error);
                setClientTrackingStatus('O rastreamento de localização ainda não foi configurado no banco. Execute a seção de localização do arquivo supabase-setup.sql no SQL Editor do Supabase.', false);
                return;
            }
            throw error;
        }
        if (data) {
            applyClientCourierLocation(data);
        } else if (clientTrackingOrderId === order.id && !clientCourierMarker) {
            setClientTrackingStatus('Entregador conectado à entrega. Aguardando a primeira atualização do GPS…', false);
        }
    }

    function subscribeClientOrderUpdates() {
        if (!app.user || app.profile?.role !== 'client') return;
        removeRealtimeChannel(clientOrdersChannel);
        const clientId = app.user.id;
        clientOrdersChannel = app.client.channel(`client-orders-${clientId}`)
            .on('postgres_changes', {
                event: 'UPDATE',
                schema: 'public',
                table: 'delivery_orders',
                filter: `client_id=eq.${clientId}`
            }, () => {
                if (clientOrdersRefreshTimer) clearTimeout(clientOrdersRefreshTimer);
                clientOrdersRefreshTimer = setTimeout(() => {
                    carregarPedidosCliente().catch(error => fail(error, 'Erro ao atualizar pedidos em tempo real'));
                }, 250);
            })
            .subscribe((status, error) => {
                if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && error) {
                    console.error('Falha no canal Realtime dos pedidos do cliente.', error);
                    setClientTrackingStatus('A conexão em tempo real dos pedidos falhou. Atualize a página para tentar novamente.', true);
                }
            });
    }

    function subscribeCourierOrderUpdates() {
        if (!app.user || app.profile?.role !== 'courier') return;
        removeRealtimeChannel(courierOrdersChannel);
        courierOrdersChannel = app.client.channel(`courier-orders-${app.user.id}`)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'delivery_orders'
            }, () => {
                if (courierOrdersRefreshTimer) clearTimeout(courierOrdersRefreshTimer);
                courierOrdersRefreshTimer = setTimeout(() => {
                    Promise.all([carregarPedidosDisponiveisEntregador(), carregarEntregaAtivaEntregador()])
                        .catch(error => fail(error, 'Erro ao atualizar ofertas em tempo real'));
                }, 250);
            })
            .subscribe((status, error) => {
                if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && error) {
                    console.error('Falha no canal Realtime das ofertas do entregador.', error);
                }
            });
    }

    async function acompanharPedidoCliente(orderId) {
        const order = app.orders.find(item => item.id === orderId);
        if (!order) {
            showMessage('Não foi possível localizar este pedido na lista.', 'error');
            return;
        }
        if (!order.courier_id || !ACTIVE_STATUSES.includes(order.status)) {
            setClientTrackingStatus('O acompanhamento ficará disponível quando um entregador aceitar esta entrega.');
            return;
        }
        await startClientLocationTracking(order);
    }

    function openAuthModal(mode) {
        definirModoAuth(mode || 'login');
        document.getElementById('modal-auth').classList.remove('hidden');
    }

    function atualizarEstadoAceiteTermos() {
        const signup = app.authMode === 'signup';
        const termsField = document.getElementById('auth-terms-field');
        const checkbox = document.getElementById('auth-terms-accepted');
        const accepted = checkbox.checked;
        const error = document.getElementById('auth-terms-error');
        termsField.classList.toggle('hidden', !signup);
        checkbox.required = signup;
        document.getElementById('auth-submit').disabled = signup && !accepted;
        if (accepted) error.classList.add('hidden');
    }

    function openLegalDocument(type, trigger) {
        const isTerms = type === 'terms';
        document.getElementById('legal-document-title').textContent = isTerms ? 'Termos de Uso' : 'Política de Privacidade';
        document.getElementById('legal-terms-content').classList.toggle('hidden', !isTerms);
        document.getElementById('legal-privacy-content').classList.toggle('hidden', isTerms);
        legalModalTrigger = trigger || document.activeElement;
        const modal = document.getElementById('legal-document-modal');
        modal.classList.remove('hidden');
        modal.classList.add('flex');
        document.getElementById('legal-document-close').focus();
    }

    function closeLegalDocument() {
        const modal = document.getElementById('legal-document-modal');
        modal.classList.remove('flex');
        modal.classList.add('hidden');
        legalModalTrigger?.focus();
        legalModalTrigger = null;
    }

    function openAuthForRole(role) {
        document.getElementById('auth-perfil').value = role === 'courier' ? 'courier' : 'client';
        openAuthModal('login');
    }

    function startCourierSignup() {
        document.getElementById('auth-perfil').value = 'courier';
        openAuthModal('signup');
        atualizarCamposCadastroAuth();
    }

    function closeAuthModal() {
        const cancelRecoverySession = app.passwordRecovery.verified;
        resetPasswordRecovery();
        document.getElementById('modal-auth').classList.add('hidden');
        if (cancelRecoverySession && app.client) {
            app.client.auth.signOut()
                .then(({ error }) => {
                    if (error) fail(error, 'Não foi possível cancelar a recuperação de senha');
                })
                .catch(error => fail(error, 'Não foi possível cancelar a recuperação de senha'));
        }
    }

    function definirModoAuth(mode) {
        app.authMode = mode === 'signup' ? 'signup' : 'login';
        const signup = app.authMode === 'signup';
        resetPasswordRecovery();
        document.getElementById('auth-flow-message').classList.add('hidden');
        document.getElementById('auth-terms-accepted').checked = false;
        document.getElementById('auth-terms-error').classList.add('hidden');
        document.getElementById('auth-form').classList.remove('hidden');
        document.getElementById('auth-title').textContent = signup ? 'Criar conta Duck Delivery' : 'Acessar conta';
        document.getElementById('auth-mode-login').className = `px-3 py-1.5 rounded-lg text-sm font-semibold ${signup ? 'text-slate-500' : 'bg-brand-50 text-brand-700'}`;
        document.getElementById('auth-mode-signup').className = `px-3 py-1.5 rounded-lg text-sm font-semibold ${signup ? 'bg-brand-50 text-brand-700' : 'text-slate-500'}`;
        document.getElementById('auth-mode-login').classList.remove('hidden');
        document.getElementById('auth-mode-signup').classList.remove('hidden');
        document.getElementById('auth-name-field').classList.toggle('hidden', !signup);
        document.getElementById('auth-phone-field').classList.toggle('hidden', !signup);
        document.getElementById('auth-role-field').classList.remove('hidden');
        document.querySelector('#auth-role-field label').textContent = signup ? 'Tipo de cadastro' : 'Entrar como';
        document.getElementById('auth-password').autocomplete = signup ? 'new-password' : 'current-password';
        document.getElementById('auth-password').minLength = signup ? 8 : 1;
        document.getElementById('auth-nome').required = signup;
        document.getElementById('auth-telefone').required = signup;
        document.getElementById('auth-submit').textContent = signup ? 'Criar conta' : 'Entrar no Duck Delivery';
        document.getElementById('auth-forgot-password').classList.toggle('hidden', signup);
        atualizarEstadoAceiteTermos();
        atualizarCamposCadastroAuth();
    }

    function resetPasswordRecovery() {
        app.passwordRecovery.email = '';
        app.passwordRecovery.verified = false;
        const recoveryPanel = document.getElementById('auth-recovery-panel');
        if (recoveryPanel) recoveryPanel.classList.add('hidden');
        const recoveryMessage = document.getElementById('auth-recovery-message');
        if (recoveryMessage) recoveryMessage.classList.add('hidden');
        ['auth-recovery-email', 'auth-recovery-code', 'auth-recovery-new-password', 'auth-recovery-confirm-password']
            .forEach(id => {
                const field = document.getElementById(id);
                if (field) field.value = '';
            });
        ['auth-recovery-code-step', 'auth-recovery-password-step']
            .forEach(id => {
                const step = document.getElementById(id);
                if (step) step.classList.add('hidden');
            });
        const emailForm = document.getElementById('auth-recovery-email-form');
        if (emailForm) emailForm.classList.remove('hidden');
    }

    function mostrarMensagemRecuperacao(message, type) {
        const element = document.getElementById('auth-recovery-message');
        element.className = `mb-4 rounded-xl px-4 py-3 text-sm ${type === 'error' ? 'bg-rose-50 text-rose-800 border border-rose-200' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'}`;
        element.textContent = message;
        element.classList.remove('hidden');
    }

    function abrirRecuperacaoSenha() {
        hideMessage();
        resetPasswordRecovery();
        const email = document.getElementById('auth-email').value.trim().toLowerCase();
        document.getElementById('auth-recovery-email').value = email;
        document.getElementById('auth-form').classList.add('hidden');
        document.getElementById('auth-mode-login').classList.add('hidden');
        document.getElementById('auth-mode-signup').classList.add('hidden');
        document.getElementById('auth-title').textContent = 'Recuperar senha';
        document.getElementById('auth-recovery-panel').classList.remove('hidden');
    }

    async function voltarAoLogin() {
        if (app.passwordRecovery.verified) {
            const { error } = await app.client.auth.signOut();
            if (error) throw error;
        }
        resetPasswordRecovery();
        definirModoAuth('login');
    }

    async function enviarCodigoRecuperacao() {
        const emailField = document.getElementById('auth-recovery-email');
        const email = emailField.value.trim().toLowerCase();
        if (!emailField.checkValidity()) {
            emailField.reportValidity();
            return;
        }

        const { error } = await app.client.auth.resetPasswordForEmail(email);
        if (error) throw error;

        app.passwordRecovery.email = email;
        document.getElementById('auth-recovery-email-form').classList.add('hidden');
        document.getElementById('auth-recovery-code-step').classList.remove('hidden');
        document.getElementById('auth-title').textContent = 'Verificar identidade';
        mostrarMensagemRecuperacao('Se este e-mail estiver cadastrado, enviaremos um código de recuperação.', 'success');
    }

    async function verificarCodigoRecuperacao() {
        const code = document.getElementById('auth-recovery-code').value.trim();
        if (!/^\d{6}$/.test(code)) {
            mostrarMensagemRecuperacao('Informe o código de 6 dígitos recebido por e-mail.', 'error');
            return;
        }

        const { data, error } = await app.client.auth.verifyOtp({
            email: app.passwordRecovery.email,
            token: code,
            type: 'recovery'
        });
        if (error) throw error;
        if (!data.session || data.user?.email?.toLowerCase() !== app.passwordRecovery.email) {
            throw new Error('Não foi possível confirmar o código para este e-mail.');
        }

        app.passwordRecovery.verified = true;
        document.getElementById('auth-recovery-code-step').classList.add('hidden');
        document.getElementById('auth-recovery-password-step').classList.remove('hidden');
        document.getElementById('auth-title').textContent = 'Criar nova senha';
        mostrarMensagemRecuperacao('Código validado. Agora escolha sua nova senha.', 'success');
    }

    async function salvarNovaSenha() {
        if (!app.passwordRecovery.verified) {
            throw new Error('Valide o código enviado por e-mail antes de criar uma nova senha.');
        }

        const password = document.getElementById('auth-recovery-new-password').value;
        const confirmation = document.getElementById('auth-recovery-confirm-password').value;
        if (password.length < 8) {
            mostrarMensagemRecuperacao('A nova senha deve ter pelo menos 8 caracteres.', 'error');
            return;
        }
        if (password !== confirmation) {
            mostrarMensagemRecuperacao('As senhas informadas não coincidem.', 'error');
            return;
        }

        const { error } = await app.client.auth.updateUser({ password });
        if (error) throw error;

        resetPasswordRecovery();
        document.getElementById('modal-auth').classList.add('hidden');
        showMessage('Senha alterada com sucesso. Você já está conectado.', 'success');
    }

    function executarAcaoRecuperacao(action, context) {
        return async event => {
            event.preventDefault();
            document.getElementById('auth-recovery-message').classList.add('hidden');
            try {
                await action();
            } catch (error) {
                console.error(context, error);
                mostrarMensagemRecuperacao(`${context}: ${error.message || 'erro inesperado'}`, 'error');
            }
        };
    }

    function atualizarCamposCadastroAuth() {
        document.getElementById('auth-flow-message').classList.add('hidden');
        atualizarEstadoAceiteTermos();
        const courier = app.authMode === 'signup' && document.getElementById('auth-perfil').value === 'courier';
        const motorcycle = document.getElementById('auth-vehicle-type').value === 'motorcycle';
        document.getElementById('auth-courier-fields').classList.toggle('hidden', !courier);
        document.getElementById('auth-motorcycle-fields').classList.toggle('hidden', !motorcycle);
        document.getElementById('auth-plate').required = courier && motorcycle;
        document.getElementById('auth-vehicle-info').required = courier && motorcycle;
        document.getElementById('auth-pix-type').required = courier;
        document.getElementById('auth-pix-key').required = courier;
        document.getElementById('auth-documents').required = false;
    }

    async function enviarFormularioAuth() {
        hideMessage();
        const email = document.getElementById('auth-email').value.trim().toLowerCase();
        const password = document.getElementById('auth-password').value;
        if (app.authMode === 'signup' && !document.getElementById('auth-terms-accepted').checked) {
            const error = document.getElementById('auth-terms-error');
            error.textContent = 'Aceite os Termos de Uso e a Política de Privacidade para criar sua conta.';
            error.classList.remove('hidden');
            document.getElementById('auth-terms-accepted').focus();
            return;
        }
        try {
            if (app.authMode === 'signup') {
                const role = document.getElementById('auth-perfil').value;
                const vehicleType = document.getElementById('auth-vehicle-type').value;
                const signupOptions = {
                    data: {
                        full_name: document.getElementById('auth-nome').value.trim(),
                        phone: document.getElementById('auth-telefone').value.trim(),
                        role,
                        vehicle_type: vehicleType,
                        plate: vehicleType === 'motorcycle' ? document.getElementById('auth-plate').value.trim().toUpperCase() : '',
                        vehicle_info: vehicleType === 'motorcycle' ? document.getElementById('auth-vehicle-info').value.trim() : '',
                        pix_type: role === 'courier' ? document.getElementById('auth-pix-type').value : '',
                        pix_key: role === 'courier' ? document.getElementById('auth-pix-key').value.trim() : ''
                    }
                };
                if (window.location.protocol !== 'file:') signupOptions.emailRedirectTo = window.location.href;
                const { data, error } = await app.client.auth.signUp({
                    email,
                    password,
                    options: signupOptions
                });
                if (error) throw error;
                if (!data.user) {
                    throw new Error('O Supabase não retornou os dados da conta criada.');
                }
                if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
                    closeAuthModal();
                    showMessage('Já existe uma conta com este e-mail. Entre com sua senha ou use “Esqueci minha senha”.', 'error');
                    return;
                }
                if (data.session && role === 'courier') {
                    await applySession(data.session);
                    const files = document.getElementById('auth-documents').files;
                    if (files.length) await uploadCourierDocuments(files);
                } else if (data.session) {
                    await applySession(data.session);
                }
                if (data.session) {
                    const { error: signOutError } = await app.client.auth.signOut();
                    if (signOutError) throw signOutError;
                    await applySession(null);
                    document.getElementById('auth-email').value = email;
                    definirModoAuth('login');
                    document.getElementById('auth-flow-message').textContent = 'Cadastro concluído. Seu perfil está pendente de aprovação; você poderá entrar para acompanhar a análise.';
                    document.getElementById('auth-flow-message').classList.remove('hidden');
                    return;
                }
                if (role === 'courier') {
                    closeAuthModal();
                    showMessage('Conta criada. Confirme o e-mail e entre para enviar os documentos e acompanhar a análise do cadastro.', 'success');
                    return;
                }
                closeAuthModal();
                showMessage('Conta criada. Confirme o endereço de e-mail para entrar.', 'success');
                return;
            }

            const { data, error } = await app.client.auth.signInWithPassword({ email, password });
            if (error) throw error;
            await applySession(data.session);
            if (!app.user || !app.profile) return;
            const requestedRole = document.getElementById('auth-perfil').value;
            if (!roleIsAdmin() && app.profile?.role !== requestedRole) {
                const actualRole = app.profile?.role === 'courier' ? 'Entregador' : 'Parceiro';
                await app.client.auth.signOut();
                await applySession(null);
                document.getElementById('auth-email').value = email;
                document.getElementById('auth-flow-message').textContent = `Esta conta está cadastrada como ${actualRole}. Selecione esse perfil para entrar.`;
                document.getElementById('auth-flow-message').classList.remove('hidden');
                return;
            }
            closeAuthModal();
            switchTab(roleIsAdmin() ? 'admin' : app.profile?.role === 'courier' ? 'entregador' : 'cliente');
            if (!roleIsAdmin() && app.profile.account_status === 'pending') {
                showMessage('Seu cadastro está aguardando aprovação do administrador. Você ainda não pode solicitar pedidos nem aceitar corridas.', 'warning');
                return;
            }
            showMessage('Acesso realizado com sucesso.', 'success');
        } catch (error) {
            fail(error, 'Não foi possível concluir o acesso');
        }
    }

    async function handleAuthButton() {
        if (!app.user) {
            openAuthModal('login');
            return;
        }
        const { error } = await app.client.auth.signOut();
        if (error) {
            fail(error, 'Não foi possível sair da conta');
            return;
        }
        await applySession(null);
        switchTab('cliente');
        showMessage('Você saiu da sua conta.', 'success');
    }

    function selecionarAbaAdmin(section, shouldScroll) {
        if (!roleIsAdmin()) return;
        const buttons = Array.from(document.querySelectorAll('[data-admin-tab]'));
        const activeButton = buttons.find(button => button.dataset.adminTab === section);
        if (!activeButton) return;

        document.querySelectorAll('[data-admin-section]').forEach(panel => {
            panel.classList.toggle('hidden', panel.id === 'admin-activity-section' || panel.dataset.adminSection !== section);
        });
        const sectionCards = document.getElementById('admin-section-cards');
        if (sectionCards) sectionCards.classList.toggle('hidden', section === 'tarifas' || section === 'resumo');

        buttons.forEach(button => {
            const active = button === activeButton;
            button.setAttribute('aria-pressed', String(active));
            button.className = active
                ? 'inline-flex shrink-0 items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition'
                : 'inline-flex shrink-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-600 transition hover:border-brand-300 hover:text-brand-700';
        });

        const tabList = document.getElementById('admin-section-tabs');
        if (tabList) {
            const activeButtonLeft = activeButton.getBoundingClientRect().left
                - tabList.getBoundingClientRect().left
                + tabList.scrollLeft;
            tabList.scrollTo({
                left: activeButtonLeft - (tabList.clientWidth - activeButton.clientWidth) / 2,
                behavior: 'smooth'
            });
        }

        if (shouldScroll !== false) {
            const activePanel = Array.from(document.querySelectorAll('[data-admin-section]'))
                .find(panel => panel.dataset.adminSection === section && !panel.classList.contains('hidden'));
            if (activePanel) {
                const header = document.querySelector('header');
                const top = activePanel.getBoundingClientRect().top + window.scrollY - (header?.offsetHeight || 0) - 12;
                window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
            }
        }
    }

    async function switchTab(tab) {
        hideMessage();
        if ((tab === 'cliente' || tab === 'entregador') && !app.user) {
            openAuthForRole(tab === 'entregador' ? 'courier' : 'client');
            return;
        }
        if (tab === 'cliente' && roleIsAdmin()) {
            showMessage('Administradores devem usar o painel administrativo.', 'error');
            return;
        }
        if (tab === 'entregador' && roleIsAdmin()) {
            showMessage('Administradores não podem usar as funções de entregador.', 'error');
            return;
        }
        if (tab === 'cliente' && app.profile?.role === 'courier') {
            showMessage('Esta conta está cadastrada como entregador.', 'error');
            return;
        }
        if (tab === 'entregador' && app.profile?.role === 'client') {
            showMessage('Esta conta está cadastrada como parceiro.', 'error');
            return;
        }
        if (tab === 'admin' && !roleIsAdmin()) {
            showMessage('Acesso restrito à administração.', 'error');
            return;
        }

        ['cliente', 'entregador', 'admin'].forEach(view => {
            document.getElementById(`view-${view}`).classList.toggle('hidden', view !== tab);
            const desktopButton = document.getElementById(`nav-${view}`);
            if (desktopButton && !desktopButton.classList.contains('hidden')) {
                desktopButton.className = `px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${view === tab ? 'text-white bg-brand-500 shadow' : 'text-slate-300 hover:text-white'}`;
            }
        });
        if (tab === 'admin') selecionarAbaAdmin('resumo', false);
        if (tab === 'cliente') setTimeout(() => mapa?.invalidateSize(), 200);
        if (tab === 'entregador') {
            if (app.profile?.role === 'courier') await carregarPainelEntregador();
            else clearCourierDashboard();
        }
        if (tab === 'admin') await carregarDashboardAdmin();
    }

    async function carregarPedidosCliente() {
        const tbody = document.getElementById('lista-pedidos-cliente');
        tbody.innerHTML = '';
        if (!app.user || app.profile?.role !== 'client' || app.profile.account_status !== 'approved' || roleIsAdmin()) return;

        const { data, error } = await app.client.from('delivery_orders').select('*').order('created_at', { ascending: false }).limit(50);
        if (error) throw error;
        app.orders = data || [];
        const ratedIds = new Set();
        const { data: ratings, error: ratingError } = await app.client.from('courier_ratings').select('order_id');
        if (ratingError) throw ratingError;
        (ratings || []).forEach(rating => ratedIds.add(rating.order_id));

        app.orders.forEach(order => {
            const tr = document.createElement('tr');
            tr.className = 'hover:bg-slate-50 transition';
            const code = order.id.slice(0, 8).toUpperCase();
            const canRate = order.status === 'delivered' && order.courier_id && !ratedIds.has(order.id);
            const canTrack = Boolean(order.courier_id && ACTIVE_STATUSES.includes(order.status));
            tr.innerHTML = `
                <td class="py-3 px-4 font-bold text-brand-600">${escapeHtml(code)}</td>
                <td class="py-3 px-4"><p class="font-medium text-slate-800">${escapeHtml(order.pickup_address)}</p><p class="text-xs text-slate-400">↳ ${escapeHtml(order.dropoff_address)}</p>${order.is_scheduled ? `<p class="mt-1 text-[11px] font-semibold text-violet-700">Entrega programada · coleta ${escapeHtml(formatOrderDateTime(order.scheduled_pickup_at))}</p>` : ''}</td>
                <td class="py-3 px-4 capitalize">${order.vehicle_type === 'motorcycle' ? 'Motocicleta' : 'Bicicleta'}</td>
                <td class="py-3 px-4 font-bold text-slate-900">${money(order.total_amount)}</td>
                <td class="py-3 px-4">${order.status === 'expired'
                    ? '<span class="rounded-full bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-700">Expirado</span>'
                    : escapeHtml(STATUS_LABELS[order.status] || order.status)}</td>
                <td class="py-3 px-4 text-right">${canTrack ? `<button data-track-id="${escapeHtml(order.id)}" class="text-xs text-emerald-700 hover:underline">Acompanhar</button>` : order.status === 'pending' ? `<button data-cancel-id="${escapeHtml(order.id)}" class="text-xs text-rose-500 hover:underline">Cancelar</button>` : canRate ? `<button data-rate-id="${escapeHtml(order.id)}" class="text-xs text-brand-600 hover:underline">Avaliar entregador</button>` : '—'}</td>
            `;
            tbody.appendChild(tr);
        });
        tbody.querySelectorAll('[data-cancel-id]').forEach(button => button.addEventListener('click', () => cancelarPedido(button.dataset.cancelId)));
        tbody.querySelectorAll('[data-rate-id]').forEach(button => button.addEventListener('click', () => avaliarEntregador(button.dataset.rateId)));
        tbody.querySelectorAll('[data-track-id]').forEach(button => button.addEventListener('click', () => {
            acompanharPedidoCliente(button.dataset.trackId).catch(error => fail(error, 'Não foi possível acompanhar a entrega'));
        }));

        const activeOrders = app.orders.filter(order => order.courier_id && ACTIVE_STATUSES.includes(order.status));
        const orderToTrack = activeOrders.find(order => order.id === clientTrackingOrderId) || activeOrders[0];
        if (orderToTrack) {
            startClientLocationTracking(orderToTrack).catch(error => fail(error, 'Não foi possível carregar a localização do entregador'));
        } else {
            stopClientLocationTracking();
        }
    }

    async function criarPedido() {
        if (!app.user || app.profile?.role !== 'client' || roleIsAdmin()) {
            showMessage('Entre em uma conta de parceiro para solicitar uma entrega.', 'error');
            openAuthModal('login');
            return;
        }
        if (app.profile.account_status !== 'approved') {
            showMessage('Seu cadastro está aguardando aprovação do administrador.', 'warning');
            return;
        }
        const form = document.getElementById('form-pedido');
        if (!form.reportValidity()) return;
        const isScheduled = document.getElementById('entrega-programada').checked;
        let scheduledPickupAt = null;
        let expiresAt = null;
        if (isScheduled) {
            const pickupValue = document.getElementById('horario-coleta-programado').value;
            scheduledPickupAt = new Date(pickupValue);
            if (!pickupValue || Number.isNaN(scheduledPickupAt.getTime()) || scheduledPickupAt.getTime() <= Date.now()) {
                showMessage('Escolha um horário futuro para a coleta programada.', 'error');
                return;
            }
            const expirationMinutes = Number(document.getElementById('prazo-expiracao-programado').value);
            expiresAt = new Date(scheduledPickupAt.getTime() + expirationMinutes * 60 * 1000);
        }

        try {
            await buscarEAtualizarRota();
            if (isScheduled && scheduledPickupAt.getTime() <= Date.now()) {
                showMessage('O horário programado precisa continuar no futuro até a criação do pedido.', 'error');
                return;
            }
            const distance = Number(document.getElementById('distancia-simulated').value);
            const vehicle = app.selectedVehicle;
            const payload = {
                client_id: app.user.id,
                pickup_address: document.getElementById('origem').value.trim(),
                dropoff_address: document.getElementById('destino').value.trim(),
                description: document.getElementById('descricao').value.trim(),
                notes: document.getElementById('observacoes').value.trim(),
                vehicle_type: vehicle,
                distance_km: distance,
                pickup_latitude: coordsOrigem?.[0] ?? null,
                pickup_longitude: coordsOrigem?.[1] ?? null,
                dropoff_latitude: coordsDestino?.[0] ?? null,
                dropoff_longitude: coordsDestino?.[1] ?? null,
                is_scheduled: isScheduled,
                scheduled_pickup_at: scheduledPickupAt?.toISOString() ?? null,
                expires_at: expiresAt?.toISOString() ?? null
            };
            const { data, error } = await app.client.from('delivery_orders').insert(payload).select().single();
            if (error) throw error;
            form.reset();
            window.atualizarEntregaProgramada(false);
            if (typeof window.selecionarVeiculo === 'function') window.selecionarVeiculo('moto');
            await carregarPedidosCliente();
            const orderLabel = data.id.slice(0, 8).toUpperCase();
            const confirmation = isScheduled
                ? `Solicitação ${orderLabel} programada para ${formatOrderDateTime(data.scheduled_pickup_at)}. O prazo para aceite termina às ${formatOrderDateTime(data.expires_at)}.`
                : `Solicitação ${orderLabel} criada. O valor final foi calculado pelo sistema.`;
            showMessage(confirmation, 'success');
        } catch (error) {
            fail(error, 'Não foi possível criar o pedido');
        }
    }

    function atualizarEntregaProgramada(enabled) {
        const options = document.getElementById('entrega-programada-opcoes');
        const pickupInput = document.getElementById('horario-coleta-programado');
        if (!options || !pickupInput) return;
        options.classList.toggle('hidden', !enabled);
        options.classList.toggle('grid', enabled);
        pickupInput.required = enabled;
        const minimum = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        pickupInput.min = minimum;
    }

    async function cancelarPedido(id) {
        if (!confirm('Deseja cancelar este pedido?')) return;
        const { error } = await app.client.rpc('cancel_delivery', { p_order_id: id });
        if (error) {
            fail(error, 'Não foi possível cancelar o pedido');
            return;
        }
        await carregarPedidosCliente();
        showMessage('Pedido cancelado.', 'success');
    }

    async function avaliarEntregador(orderId) {
        const stars = Number(prompt('Qual nota de 1 a 5 você dá para a entrega?'));
        if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
            showMessage('A avaliação deve ser uma nota inteira entre 1 e 5.', 'error');
            return;
        }
        const comment = prompt('Comentário (opcional):') || '';
        const order = app.orders.find(item => item.id === orderId);
        if (!order?.courier_id) return;
        const { error } = await app.client.from('courier_ratings').insert({
            order_id: orderId,
            client_id: app.user.id,
            courier_id: order.courier_id,
            stars,
            comment: comment.trim().slice(0, 500)
        });
        if (error) {
            fail(error, 'Não foi possível salvar a avaliação');
            return;
        }
        await carregarPedidosCliente();
        showMessage('Obrigado pela avaliação.', 'success');
    }

    function carregarTarifasNoForm() {
        document.getElementById('cfg-taxa-minima').value = app.settings.minimum_fee;
        document.getElementById('cfg-km-moto').value = app.settings.motorcycle_per_km;
        document.getElementById('cfg-km-bike').value = app.settings.bicycle_per_km;
        document.getElementById('cfg-taxa-adicional').value = app.settings.additional_fee;
        document.getElementById('cfg-comissao-ativa').checked = app.settings.commission_enabled;
        document.getElementById('cfg-taxa-plataforma').value = app.settings.platform_fee_percent;
        document.getElementById('cfg-cancelamento-apos-aceite').checked = app.settings.allow_cancel_after_acceptance;
    }

    function atualizarEstimativa() {
        const distance = Number(document.getElementById('distancia-simulated').value) || 5;
        const bike = app.selectedVehicle === 'bicycle';
        const rate = bike ? app.settings.bicycle_per_km : app.settings.motorcycle_per_km;
        const price = Number(app.settings.minimum_fee) + distance * Number(rate) + Number(app.settings.additional_fee || 0);
        document.getElementById('estimativa-preco').textContent = money(price);
        document.getElementById('estimativa-tempo').textContent = `Tempo est.: ~${Math.round(distance * (bike ? 5 : 3) + 5)} min`;
    }

    async function salvarTarifas() {
        const values = {
            minimum_fee: Number(document.getElementById('cfg-taxa-minima').value),
            motorcycle_per_km: Number(document.getElementById('cfg-km-moto').value),
            bicycle_per_km: Number(document.getElementById('cfg-km-bike').value),
            additional_fee: Number(document.getElementById('cfg-taxa-adicional').value),
            commission_enabled: document.getElementById('cfg-comissao-ativa').checked,
            platform_fee_percent: Number(document.getElementById('cfg-taxa-plataforma').value),
            allow_cancel_after_acceptance: document.getElementById('cfg-cancelamento-apos-aceite').checked
        };
        const { error } = await app.client.from('platform_settings').update(values).eq('id', true);
        if (error) {
            fail(error, 'Não foi possível salvar as tarifas');
            return;
        }
        app.settings = { ...app.settings, ...values };
        atualizarEstimativa();
        showMessage('Tarifas atualizadas.', 'success');
    }

    function statusApproval(status) {
        return { pending: 'Pendente', approved: 'Aprovado', rejected: 'Recusado', suspended: 'Suspenso' }[status] || status;
    }

    function updateVehicleFields() {
        const motorcycle = document.getElementById('courier-vehicle-type').value === 'motorcycle';
        document.getElementById('courier-motorcycle-fields').classList.toggle('hidden', !motorcycle);
        document.getElementById('courier-plate').required = motorcycle;
        document.getElementById('courier-vehicle-info').required = motorcycle;
    }

    async function carregarPainelEntregador() {
        if (app.profile?.role !== 'courier') return;
        document.getElementById('courier-registration-required').classList.add('hidden');
        document.getElementById('courier-dashboard').classList.remove('hidden');
        await loadCourierProfile();
        if (!app.courier) throw new Error('Cadastro de entregador não encontrado.');

        const approved = app.profile.account_status === 'approved' && app.courier.approval_status === 'approved';
        const statusText = approved ? 'Aprovado' : app.courier.approval_status === 'rejected' ? 'Recusado' : 'Pendente';
        const statusClass = approved ? 'text-emerald-700 bg-emerald-50' : app.courier.approval_status === 'rejected' ? 'text-rose-700 bg-rose-50' : 'text-amber-800 bg-amber-50';
        document.getElementById('courier-status-card').innerHTML = `
            <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div><h2 class="text-xl font-bold text-dark-900">Painel do entregador</h2>
                <p class="text-sm text-slate-600 mt-1">Cadastro: <span class="inline-flex px-2 py-0.5 rounded-lg font-semibold ${statusClass}">${statusText}</span></p>
                ${app.courier.rejection_reason ? `<p class="text-sm text-rose-700 mt-2">Motivo: ${escapeHtml(app.courier.rejection_reason)}</p>` : ''}
                ${!approved ? '<p class="text-xs text-slate-500 mt-2">Pedidos reais só ficam disponíveis após aprovação administrativa e envio dos documentos.</p>' : ''}
                </div>
            </div>`;
        document.getElementById('courier-profile-card').classList.toggle('hidden', approved);
        document.getElementById('courier-profile-name').value = app.profile.full_name || '';
        document.getElementById('courier-profile-phone').value = app.profile.phone || '';
        document.getElementById('courier-vehicle-type').value = app.courier.vehicle_type;
        document.getElementById('courier-plate').value = app.courier.plate || '';
        document.getElementById('courier-vehicle-info').value = app.courier.vehicle_info || '';
        const profileLocked = approved;
        ['courier-vehicle-type', 'courier-plate', 'courier-vehicle-info'].forEach(id => {
            document.getElementById(id).disabled = profileLocked;
        });
        document.getElementById('courier-profile-name').disabled = false;
        document.getElementById('courier-profile-phone').disabled = false;
        document.getElementById('courier-documents').disabled = approved;
        document.getElementById('courier-save-profile').disabled = approved;
        document.getElementById('courier-save-profile').classList.toggle('opacity-50', approved);
        document.getElementById('courier-motorcycle-fields').classList.toggle('hidden', app.courier.vehicle_type !== 'motorcycle');
        document.getElementById('courier-plate').required = !profileLocked && app.courier.vehicle_type === 'motorcycle';
        document.getElementById('courier-vehicle-info').required = !profileLocked && app.courier.vehicle_type === 'motorcycle';
        const availabilityToggle = document.getElementById('toggle-online');
        availabilityToggle.disabled = !approved;
        availabilityToggle.checked = Boolean(approved && app.courier.is_online);
        document.getElementById('status-online-text').textContent = availabilityToggle.checked ? 'ONLINE' : 'OFFLINE';
        atualizarBotaoStatusEntregador(availabilityToggle.checked);
        if (!approved) {
            courierAvailableOffers = [];
            document.getElementById('courier-work-area').classList.add('hidden');
            document.getElementById('courier-work-area').classList.remove('courier-live-work-area');
            document.getElementById('courier-earnings-pending').textContent = 'R$ 0,00';
            document.getElementById('courier-earnings-paid').textContent = 'R$ 0,00';
            document.getElementById('courier-deliveries-count').textContent = '0';
            document.getElementById('courier-rating-average').textContent = '—';
            document.getElementById('badge-count-disponiveis').textContent = '0';
            document.getElementById('container-pedidos-disponiveis').innerHTML = '<p class="text-sm text-slate-500">Solicitações disponíveis após aprovação do cadastro.</p>';
            setCourierAvailableOrdersVisibility(true);
            setCourierMapVisibility(false);
            document.getElementById('courier-toggle-placeholder')?.remove();
            return;
        }
        document.getElementById('courier-work-area').classList.add('courier-live-work-area');
        document.getElementById('courier-work-area').classList.remove('hidden');
        courierMapEnabled = true;
        setCourierMapVisibility(true);
        await Promise.all([
            carregarPedidosDisponiveisEntregador(),
            carregarEntregaAtivaEntregador(),
            carregarHistoricoEntregador()
        ]);
    }

    async function uploadCourierDocuments(fileList) {
        const files = Array.from(fileList || []);
        if (!files.length) return false;
        if (files.length > 5) throw new Error('Envie no máximo 5 documentos.');
        const allowed = ['application/pdf', 'image/jpeg', 'image/png'];
        const uploaded = [];
        try {
            for (const file of files) {
                if (!allowed.includes(file.type) || file.size > 10 * 1024 * 1024) {
                    throw new Error('Use arquivos PDF, JPG ou PNG de até 10 MB.');
                }
                const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
                const path = `${app.user.id}/${crypto.randomUUID()}-${safeName}`;
                const { error } = await app.client.storage.from(DOCUMENT_BUCKET).upload(path, file, {
                    contentType: file.type,
                    upsert: false
                });
                if (error) throw error;
                uploaded.push(path);
            }
            const { error } = await app.client.rpc('submit_courier_documents', { p_paths: uploaded });
            if (error) throw error;
            return true;
        } catch (error) {
            if (uploaded.length) {
                const { error: cleanupError } = await app.client.storage.from(DOCUMENT_BUCKET).remove(uploaded);
                if (cleanupError) console.error('Não foi possível limpar os documentos enviados parcialmente.', cleanupError);
            }
            throw error;
        }
    }

    async function salvarPerfilEntregador() {
        if (app.profile?.role !== 'courier' || !app.courier) return;
        const profileUpdate = {
            full_name: document.getElementById('courier-profile-name').value.trim(),
            phone: document.getElementById('courier-profile-phone').value.trim()
        };
        try {
            const { error: profileError } = await app.client.from('profiles').update(profileUpdate).eq('id', app.user.id);
            if (profileError) throw profileError;
            const vehicleType = document.getElementById('courier-vehicle-type').value;
            const courierUpdate = {
                vehicle_type: vehicleType,
                plate: vehicleType === 'motorcycle' ? document.getElementById('courier-plate').value.trim().toUpperCase() : null,
                vehicle_info: vehicleType === 'motorcycle' ? document.getElementById('courier-vehicle-info').value.trim() : 'Bicicleta'
            };
            const { error: courierError } = await app.client.from('courier_profiles').update(courierUpdate).eq('user_id', app.user.id);
            if (courierError) throw courierError;

            const files = document.getElementById('courier-documents').files;
            if (files.length) await uploadCourierDocuments(files);
            await carregarPainelEntregador();
            showMessage(files.length ? 'Perfil salvo. Documentos enviados para análise administrativa.' : 'Perfil salvo. Envie os documentos para solicitar a análise.', 'success');
        } catch (error) {
            fail(error, 'Não foi possível salvar o cadastro');
        }
    }

    async function toggleOnlineEntregador(online) {
        if (app.profile?.account_status !== 'approved' || app.courier?.approval_status !== 'approved') {
            showMessage('Somente entregadores aprovados podem ficar online.', 'error');
            return;
        }
        const { error } = await app.client.rpc('set_courier_online', { p_online: online });
        if (error) {
            fail(error, 'Não foi possível alterar sua disponibilidade');
            await carregarPainelEntregador();
            return;
        }
        app.courier.is_online = online;
        const status = document.getElementById('status-online-text');
        if (status) status.textContent = online ? 'ONLINE' : 'OFFLINE';
        atualizarBotaoStatusEntregador(online);
        await carregarPedidosDisponiveisEntregador();
    }

    async function carregarPedidosDisponiveisEntregador() {
        const container = document.getElementById('container-pedidos-disponiveis');
        if (!container || !app.user || app.profile?.account_status !== 'approved' || app.courier?.approval_status !== 'approved') return;
        const { data: cancelledOrders, error: cancelledError } = await app.client.from('delivery_orders').select('*')
            .eq('courier_id', app.user.id).in('status', ['cancelled', 'expired'])
            .order('updated_at', { ascending: false }).limit(50);
        if (cancelledError) throw cancelledError;
        courierCancelledOrders = cancelledOrders || [];

        if (!app.courier.is_online) {
            courierAvailableOffers = [];
            const navBadge = document.getElementById('courier-nav-order-count');
            if (navBadge) navBadge.textContent = '0';
            renderCourierDeliveryTabs();
            if (!document.getElementById('courier-delivery-panel').classList.contains('hidden')) showNextCourierOffer();
            return;
        }
        const [{ data: orders, error }, { data: responses, error: responseError }] = await Promise.all([
            app.client.from('delivery_orders').select('*').eq('status', 'pending').eq('vehicle_type', app.courier.vehicle_type).order('created_at', { ascending: true }).limit(30),
            app.client.from('courier_order_responses').select('order_id').eq('courier_id', app.user.id).eq('response', 'rejected')
        ]);
        if (error) throw error;
        if (responseError) throw responseError;
        const rejected = new Set((responses || []).map(response => response.order_id));
        const now = Date.now();
        const available = (orders || []).filter(order => !rejected.has(order.id)
            && (!order.is_scheduled || new Date(order.expires_at).getTime() > now));
        courierAvailableOffers = available;
        const navBadge = document.getElementById('courier-nav-order-count');
        if (navBadge) navBadge.textContent = String(available.length);
        renderCourierDeliveryTabs();
        if (!document.getElementById('courier-delivery-panel').classList.contains('hidden')) showNextCourierOffer();
    }

    async function aceitarPedido(id) {
        const selectedOrder = courierAvailableOffers.find(order => order.id === id);
        stopCourierOfferCountdown(id);
        const { error } = await app.client.rpc('accept_delivery', { p_order_id: id });
        if (error) {
            fail(error, 'Não foi possível aceitar a solicitação');
            return;
        }
        if (selectedOrder?.is_scheduled) selecionarAbaEntregador('scheduled');
        courierMapEnabled = true;
        setCourierMapVisibility(true);
        await Promise.all([carregarPedidosDisponiveisEntregador(), carregarEntregaAtivaEntregador()]);
        showMessage('Entrega aceita. Inicie a coleta quando estiver a caminho.', 'success');
    }

    async function recusarPedido(id) {
        stopCourierOfferCountdown(id);
        const { error } = await app.client.rpc('respond_to_delivery', { p_order_id: id, p_response: 'rejected' });
        if (error) {
            fail(error, 'Não foi possível recusar a solicitação');
            return;
        }
        await carregarPedidosDisponiveisEntregador();
        showMessage('Solicitação recusada.', 'success');
    }

    async function carregarEntregaAtivaEntregador() {
        const container = document.getElementById('container-entrega-ativa');
        if (!container || !app.user || app.profile?.account_status !== 'approved' || app.courier?.approval_status !== 'approved') return;
        const { data, error } = await app.client.from('delivery_orders').select('*')
            .eq('courier_id', app.user.id).in('status', ACTIVE_STATUSES)
            .order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (error) throw error;
        if (!data) {
            courierActiveOrder = null;
            container.className = 'bg-slate-50 border border-slate-200 rounded-xl p-5 text-center text-slate-500';
            container.textContent = 'Nenhuma entrega em andamento.';
            document.getElementById('courier-active-pending-slot').appendChild(container);
            atualizarBotaoStatusEntregador(app.courier.is_online);
            setCourierAvailableOrdersVisibility(true);
            renderCourierDeliveryTabs();
            await atualizarMapaEntregaEntregador(null);
            return;
        }
        courierActiveOrder = data;
        const activeSlot = document.getElementById(data.is_scheduled ? 'courier-active-scheduled-slot' : 'courier-active-pending-slot');
        activeSlot.appendChild(container);
        atualizarBotaoStatusEntregador(app.courier.is_online, 'Em entrega');
        courierMapEnabled = true;
        setCourierAvailableOrdersVisibility(false);
        const nextStep = {
            accepted: ['pickup_started', 'Iniciar coleta'],
            pickup_started: ['collected', 'Confirmar retirada do produto'],
            collected: ['in_transit', 'Iniciar trajeto'],
            in_transit: ['delivered', 'Confirmar entrega concluída']
        }[data.status];
        const awaitingScheduledPickup = data.status === 'accepted'
            && data.is_scheduled
            && new Date(data.scheduled_pickup_at).getTime() > Date.now();
        const nextStepLabel = awaitingScheduledPickup ? 'Aguardar horário da coleta' : nextStep[1];
        container.className = 'bg-white border-2 border-emerald-500 rounded-xl p-5 space-y-4';
        container.innerHTML = `
            <div class="flex justify-between items-center"><strong>Pedido ${escapeHtml(data.id.slice(0, 8).toUpperCase())}</strong><span class="text-xs font-semibold text-brand-700">${escapeHtml(STATUS_LABELS[data.status])}</span></div>
            <div class="text-xs space-y-1 text-slate-600"><p><strong>Coleta:</strong> ${escapeHtml(data.pickup_address)}</p>${data.is_scheduled ? `<p><strong>Horário programado:</strong> ${escapeHtml(formatOrderDateTime(data.scheduled_pickup_at))}</p><p><strong>Limite para aceite:</strong> ${escapeHtml(formatOrderDateTime(data.expires_at))}</p>` : ''}<p><strong>Destino:</strong> ${escapeHtml(data.dropoff_address)}</p><p><strong>Produto:</strong> ${escapeHtml(data.description)}</p><p><strong>Distância:</strong> ${Number(data.distance_km).toLocaleString('pt-BR')} km</p><p><strong>Valor oferecido:</strong> ${money(data.courier_amount)}</p>${data.notes ? `<p><strong>Instruções:</strong> ${escapeHtml(data.notes)}</p>` : ''}</div>
            <button type="button" data-open-navigation class="w-full border border-brand-600 text-brand-700 hover:bg-brand-50 text-sm font-bold py-2.5 rounded-lg"><i class="fa-solid fa-diamond-turn-right mr-1"></i>Navegar no GPS</button>
            <button data-next-status="${nextStep[0]}" ${awaitingScheduledPickup ? 'disabled' : ''} class="w-full bg-brand-600 hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-400 text-white text-sm font-bold py-2.5 rounded-lg">${nextStepLabel}</button>
        `;
        renderCourierDeliveryTabs();
        if (!document.getElementById('courier-delivery-panel').classList.contains('hidden')) showNextCourierOffer();
        container.querySelector('[data-open-navigation]').addEventListener('click', () => {
            window.location.assign(buildGoogleMapsDirectionsUrl(data));
        });
        await atualizarMapaEntregaEntregador(data);
        startCourierLocationTracking(data);
        container.querySelector('[data-next-status]').addEventListener('click', () => {
            avancarStatus(data.id, nextStep[0], data).catch(error => fail(error, 'Não foi possível atualizar a entrega'));
        });
    }

    async function avancarStatus(id, nextStatus, order) {
        const isCompletingDelivery = nextStatus === 'delivered';
        if (isCompletingDelivery && courierDeliveryFinalizations.has(id)) return;
        if (isCompletingDelivery) courierDeliveryFinalizations.add(id);

        try {
            let gpsStatus = null;
            let gpsSaved = false;
            if (isCompletingDelivery) {
                const gps = await captureDeliveryGps();
                gpsStatus = gps.status;
                const destinationCoordinates = getValidCourierCoordinates(order?.dropoff_latitude, order?.dropoff_longitude);
                const distanceToDestination = gps.status === 'confirmed' && destinationCoordinates
                    ? calculateDistanceMeters([gps.latitude, gps.longitude], destinationCoordinates)
                    : null;
                const { error } = await app.client.rpc('complete_delivery_with_gps', {
                    p_order_id: id,
                    p_gps_latitude: gps.latitude,
                    p_gps_longitude: gps.longitude,
                    p_gps_status: gps.status,
                    p_gps_confirmed_at: gps.confirmedAt,
                    p_destination_distance_m: distanceToDestination
                });
                if (error && !isDeliveryGpsRpcUnavailable(error)) {
                    fail(error, 'Não foi possível confirmar a entrega por GPS');
                    return;
                }
                if (error) {
                    const { error: fallbackError } = await app.client.rpc('advance_delivery', {
                        p_order_id: id,
                        p_next_status: nextStatus
                    });
                    if (fallbackError) {
                        fail(fallbackError, 'Não foi possível atualizar a entrega');
                        return;
                    }
                } else {
                    gpsSaved = true;
                }
            } else {
                const { error } = await app.client.rpc('advance_delivery', { p_order_id: id, p_next_status: nextStatus });
                if (error) {
                    fail(error, 'Não foi possível atualizar a entrega');
                    return;
                }
            }

            if (isCompletingDelivery) stopCourierLocationTracking();
            await Promise.all([carregarEntregaAtivaEntregador(), carregarPedidosDisponiveisEntregador(), carregarHistoricoEntregador()]);
            if (!isCompletingDelivery) {
                showMessage(`Etapa atualizada: ${STATUS_LABELS[nextStatus]}.`, 'success');
            } else if (!gpsSaved) {
                showMessage('Entrega concluída, mas os dados de GPS não foram salvos. Execute o SQL de atualização informado para habilitar o registro.', 'warning');
            } else if (gpsStatus === 'confirmed') {
                showMessage('Entrega concluída com confirmação via GPS. Ganho registrado como pendente.', 'success');
            } else {
                showMessage('Entrega concluída. GPS indisponível / não permitido; a conclusão foi registrada sem coordenadas. Ganho registrado como pendente.', 'warning');
            }
        } finally {
            if (isCompletingDelivery) courierDeliveryFinalizations.delete(id);
        }
    }

    async function carregarHistoricoEntregador() {
        if (!app.user || app.profile?.account_status !== 'approved' || app.courier?.approval_status !== 'approved') return;
        const [{ data: earnings, error }, { data: ratings, error: ratingError }] = await Promise.all([
            app.client.from('courier_earnings').select('*').eq('courier_id', app.user.id).order('created_at', { ascending: false }).limit(50),
            app.client.from('courier_ratings').select('stars,comment,created_at,order_id').eq('courier_id', app.user.id).order('created_at', { ascending: false }).limit(50)
        ]);
        if (error) throw error;
        if (ratingError) throw ratingError;
        const pending = (earnings || []).filter(item => item.status === 'pending').reduce((sum, item) => sum + Number(item.amount), 0);
        const paid = (earnings || []).filter(item => item.status === 'paid').reduce((sum, item) => sum + Number(item.amount), 0);
        document.getElementById('courier-earnings-pending').textContent = money(pending);
        document.getElementById('courier-earnings-paid').textContent = money(paid);
        document.getElementById('courier-deliveries-count').textContent = String((earnings || []).length);
        const average = ratings?.length ? ratings.reduce((sum, item) => sum + item.stars, 0) / ratings.length : 0;
        document.getElementById('courier-rating-average').textContent = average ? `${average.toFixed(1)} ★ (${ratings.length})` : 'Ainda sem avaliações';
        document.getElementById('courier-ratings-list').innerHTML = ratings.length ? ratings.map(rating => `
            <article class="border-b border-slate-100 pb-3">
                <div class="flex justify-between gap-2"><strong class="text-amber-600">${'★'.repeat(rating.stars)}${'☆'.repeat(5 - rating.stars)}</strong><span class="text-xs text-slate-400">${new Date(rating.created_at).toLocaleDateString('pt-BR')}</span></div>
                <p class="text-sm text-slate-600 mt-1">${escapeHtml(rating.comment || 'Sem comentário.')}</p>
            </article>
        `).join('') : '<p class="text-sm text-slate-500">Ainda não há avaliações.</p>';
    }

    async function carregarTodosEntregadoresPixAdmin() {
        const courierProfiles = [];
        const pageSize = 100;
        let offset = 0;
        while (true) {
            const { data, error } = await app.client.from('profiles')
                .select('id,full_name,email,role,created_at')
                .eq('role', 'courier')
                .order('created_at', { ascending: false })
                .order('id', { ascending: true })
                .range(offset, offset + pageSize - 1);
            if (error) throw error;
            const page = data || [];
            courierProfiles.push(...page);
            if (page.length < pageSize) break;
            offset += pageSize;
        }

        const eligibleProfiles = courierProfiles.filter(profile => !isAdminEmail(profile.email));
        const courierIds = eligibleProfiles.map(profile => profile.id);
        const courierRows = [];
        for (let offset = 0; offset < courierIds.length; offset += pageSize) {
            const ids = courierIds.slice(offset, offset + pageSize);
            const { data, error } = await app.client.from('courier_profiles')
                .select('user_id,pix_type,pix_key')
                .in('user_id', ids);
            if (error) throw error;
            courierRows.push(...(data || []));
        }

        const couriersByUserId = new Map(courierRows.map(courier => [courier.user_id, courier]));
        return eligibleProfiles.map(profile => ({
            profile,
            courier: couriersByUserId.get(profile.id) || { pix_type: null, pix_key: null }
        }));
    }

    async function carregarDadosDashboardAdmin() {
        if (!roleIsAdmin()) return;
        const [
            { data: profiles, error: profileError },
            { data: couriers, error: courierError },
            { data: summaryRows, error: summaryError },
            { data: ratings, error: ratingsError },
            { data: activities, error: activitiesError },
            { data: adminProfiles, error: adminProfilesError },
            { data: currentAdminProfile, error: currentAdminProfileError },
            pixCouriers
        ] = await Promise.all([
            app.client.from('profiles').select('id,full_name,email,role,phone,account_status,block_reason').order('created_at', { ascending: false }).limit(100),
            app.client.from('courier_profiles').select('*').order('created_at', { ascending: false }).limit(100),
            app.client.rpc('admin_dashboard_summary'),
            app.client.from('courier_ratings').select('*').order('created_at', { ascending: false }).limit(100),
            app.client.from('admin_activity_log').select('*').order('created_at', { ascending: false }).limit(100),
            app.client.from('profiles').select('id,full_name,email,role,phone,account_status,block_reason').in('email', Array.from(ADMIN_EMAILS)),
            app.client.from('profiles').select('id,full_name,email,role,phone,account_status,block_reason').eq('id', app.user.id).maybeSingle(),
            carregarTodosEntregadoresPixAdmin()
        ]);
        if (profileError) throw profileError;
        if (courierError) throw courierError;
        if (summaryError) throw summaryError;
        if (ratingsError) throw ratingsError;
        if (activitiesError) throw activitiesError;
        if (adminProfilesError) throw adminProfilesError;
        if (currentAdminProfileError) throw currentAdminProfileError;
        const summary = summaryRows?.[0];
        if (!summary) throw new Error('O relatório administrativo não retornou dados.');
        const allProfiles = [...new Map([...profiles, ...adminProfiles, ...(currentAdminProfile ? [currentAdminProfile] : [])].map(profile => [profile.id, profile])).values()];
        app.adminProfileById = new Map(allProfiles.map(profile => [profile.id, profile]));
        document.getElementById('kpi-total-pedidos').textContent = String(summary.total_orders);
        document.getElementById('kpi-em-andamento').textContent = String(summary.active_orders);
        document.getElementById('kpi-concluidos').textContent = String(summary.completed_orders);
        document.getElementById('kpi-cancelados').textContent = String(summary.cancelled_orders);
        document.getElementById('kpi-faturamento').textContent = money(summary.gross_revenue);
        document.getElementById('kpi-total-clientes').textContent = String(summary.total_clients);
        document.getElementById('kpi-total-entregadores').textContent = String(summary.total_couriers);
        document.getElementById('kpi-entregadores-online').textContent = String(summary.online_couriers);
        document.getElementById('kpi-comissoes').textContent = money(summary.platform_commission);
        document.getElementById('kpi-repasses-pendentes').textContent = money(summary.pending_payouts);
        document.getElementById('kpi-repasses-concluidos').textContent = money(summary.completed_payouts);

        const profileById = app.adminProfileById;
        const pixList = document.getElementById('admin-courier-pix-list');
        pixList.innerHTML = pixCouriers.length ? '' : '<p class="text-xs text-slate-500">Nenhum entregador cadastrado.</p>';
        const pixTypeLabels = { cpf: 'CPF', email: 'E-mail', phone: 'Telefone', random: 'Chave aleatória' };
        pixCouriers.forEach(({ courier, profile }) => {
            const article = document.createElement('article');
            article.className = 'rounded-xl border border-slate-200 p-4 space-y-2';

            const name = document.createElement('strong');
            name.className = 'text-sm text-slate-800';
            name.textContent = profile.full_name || 'Entregador';
            article.appendChild(name);

            const pixKey = typeof courier.pix_key === 'string' ? courier.pix_key.trim() : '';
            if (!pixKey) {
                const missingKey = document.createElement('p');
                missingKey.className = 'text-xs font-semibold text-amber-800';
                missingKey.textContent = 'Chave Pix não informada.';
                article.appendChild(missingKey);
            } else {
                const pixType = document.createElement('p');
                pixType.className = 'text-xs text-slate-600';
                pixType.textContent = `Tipo: ${pixTypeLabels[courier.pix_type] || 'Não informado'}`;
                article.appendChild(pixType);

                const revealButton = document.createElement('button');
                revealButton.type = 'button';
                revealButton.className = 'rounded-lg bg-brand-50 px-3 py-2 text-xs font-semibold text-brand-700 hover:bg-brand-100';
                revealButton.textContent = 'Visualizar chave Pix';
                revealButton.setAttribute('aria-expanded', 'false');

                const keyText = document.createElement('p');
                keyText.className = 'hidden break-all font-mono text-sm text-slate-800';
                keyText.textContent = pixKey;
                revealButton.addEventListener('click', () => {
                    const isHidden = keyText.classList.toggle('hidden');
                    revealButton.textContent = isHidden ? 'Visualizar chave Pix' : 'Ocultar chave Pix';
                    revealButton.setAttribute('aria-expanded', String(!isHidden));
                });
                article.append(revealButton, keyText);
            }
            pixList.appendChild(article);
        });

        const reviewList = document.getElementById('admin-courier-review-list');
        reviewList.innerHTML = couriers.length ? '' : '<p class="text-xs text-slate-500">Nenhum entregador cadastrado.</p>';
        couriers.forEach(courier => {
            const profile = profileById.get(courier.user_id) || {};
            const article = document.createElement('article');
            article.className = 'border border-slate-200 rounded-xl p-4 space-y-3';
            article.innerHTML = `
                <div class="flex flex-wrap justify-between gap-2"><div><strong>${escapeHtml(profile.full_name || 'Entregador')}</strong><p class="text-xs text-slate-600">${escapeHtml(profile.email || '')} · ${escapeHtml(profile.phone || '')}</p></div><span class="text-xs font-bold px-2 py-1 rounded bg-amber-50 text-amber-800">${statusApproval(courier.approval_status)}</span></div>
                <p class="text-xs text-slate-600">${courier.vehicle_type === 'motorcycle' ? `Motocicleta · placa ${escapeHtml(courier.plate || 'não informada')} · ${escapeHtml(courier.vehicle_info)}` : 'Bicicleta'} · ${courier.is_online ? 'ONLINE' : 'offline'}${profile.account_status === 'blocked' ? ' · CONTA BLOQUEADA' : ''}</p>
                ${courier.rejection_reason ? `<p class="text-xs text-rose-700">Motivo: ${escapeHtml(courier.rejection_reason)}</p>` : ''}
                <div class="flex flex-wrap gap-2" data-documents></div>
                <div class="flex flex-wrap gap-2"><button data-approve class="bg-emerald-600 text-white text-xs font-bold px-3 py-2 rounded-lg" ${courier.document_paths.length ? '' : 'disabled'}>${courier.approval_status === 'suspended' ? 'Reativar' : 'Aprovar'}</button><button data-reject class="bg-rose-600 text-white text-xs font-bold px-3 py-2 rounded-lg">Recusar</button>${courier.approval_status === 'approved' ? '<button data-suspend class="bg-amber-600 text-white text-xs font-bold px-3 py-2 rounded-lg">Suspender</button>' : ''}${!isAdminEmail(profile.email) && courier.user_id !== app.user.id ? `<button data-delete-user-id="${escapeHtml(courier.user_id)}" class="bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold px-3 py-2 rounded-lg">Excluir</button>` : ''}</div>`;
            const documentButtons = article.querySelector('[data-documents]');
            if (!courier.document_paths.length) {
                documentButtons.textContent = 'Documentos ainda não enviados.';
            } else {
                courier.document_paths.forEach((path, index) => {
                    const button = document.createElement('button');
                    button.className = 'text-xs text-brand-700 underline';
                    button.textContent = `Abrir documento ${index + 1}`;
                    button.addEventListener('click', () => abrirDocumentoEntregador(path).catch(error => fail(error, 'Não foi possível abrir o documento')));
                    documentButtons.appendChild(button);
                });
            }
            article.querySelector('[data-approve]').addEventListener('click', () => revisarCadastroEntregador(courier.user_id, 'approved').catch(error => fail(error, 'Não foi possível aprovar o entregador')));
            article.querySelector('[data-reject]').addEventListener('click', () => revisarCadastroEntregador(courier.user_id, 'rejected').catch(error => fail(error, 'Não foi possível recusar o entregador')));
            article.querySelector('[data-suspend]')?.addEventListener('click', () => revisarCadastroEntregador(courier.user_id, 'suspended').catch(error => fail(error, 'Não foi possível suspender o entregador')));
            article.querySelector('[data-delete-user-id]')?.addEventListener('click', () => excluirContaAdmin(courier.user_id).catch(error => fail(error, 'Não foi possível excluir a conta')));
            reviewList.appendChild(article);
        });

        const clientReviewList = document.getElementById('admin-client-review-list');
        const clients = allProfiles.filter(profile => profile.role === 'client' && !isAdminEmail(profile.email));
        clientReviewList.innerHTML = '';
        if (!clients.length) {
            clientReviewList.innerHTML = '<p class="text-xs text-slate-500">Nenhum parceiro cadastrado.</p>';
        }
        clients.forEach(profile => {
            const blocked = profile.account_status === 'blocked';
            const pending = profile.account_status === 'pending';
            const statusLabel = blocked ? 'Bloqueado' : pending ? 'Pendente' : 'Aprovado';
            const statusClass = blocked ? 'bg-rose-50 text-rose-700' : pending ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700';
            const article = document.createElement('article');
            article.className = 'flex flex-col gap-3 rounded-xl border border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between';
            article.innerHTML = `
                <div>
                    <strong class="text-sm text-slate-800">${escapeHtml(profile.full_name || 'Parceiro')}</strong>
                    <p class="text-xs text-slate-600">${escapeHtml(profile.email || '')}${profile.phone ? ` · ${escapeHtml(profile.phone)}` : ''}</p>
                    <span class="mt-2 inline-flex rounded-full px-2.5 py-1 text-[10px] font-semibold ${statusClass}">${statusLabel}${blocked && profile.block_reason ? `: ${escapeHtml(profile.block_reason)}` : ''}</span>
                </div>
                <div class="flex flex-wrap gap-2">
                    ${pending ? '<button data-approve-client class="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-emerald-700">Aprovar parceiro</button>' : ''}
                    <button data-toggle-client-block class="rounded-lg ${blocked ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'} px-3 py-2 text-xs font-bold text-white transition">${blocked ? 'Desbloquear e aprovar' : 'Bloquear parceiro'}</button>
                    <button data-delete-client class="rounded-lg bg-rose-700 px-3 py-2 text-xs font-bold text-white transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50">Excluir</button>
                </div>`;
            article.querySelector('[data-approve-client]')?.addEventListener('click', () => aprovarContaAdmin(profile.id).catch(error => fail(error, 'Não foi possível aprovar o cadastro')));
            article.querySelector('[data-toggle-client-block]').addEventListener('click', () => alterarBloqueioConta(profile.id, !blocked).catch(error => fail(error, 'Não foi possível atualizar o status do parceiro')));
            article.querySelector('[data-delete-client]').addEventListener('click', event => {
                const button = event.currentTarget;
                button.disabled = true;
                const confirmationMessage = `Excluir permanentemente o cadastro de ${profile.full_name || 'este parceiro'}? O cadastro e os dados vinculados serão removidos do banco de dados Supabase. Esta ação não pode ser desfeita.`;
                excluirContaAdmin(profile.id, confirmationMessage)
                    .catch(error => fail(error, 'Não foi possível excluir o cadastro do parceiro'))
                    .finally(() => {
                        if (button.isConnected) button.disabled = false;
                    });
            });
            clientReviewList.appendChild(article);
        });

        await carregarPedidosAdmin(true);
        const usersBody = document.getElementById('lista-usuarios-admin');
        usersBody.innerHTML = allProfiles.map(profile => {
            const blocked = profile.account_status === 'blocked';
            const isSelf = profile.id === app.user.id;
            const isAdminAccount = isAdminEmail(profile.email);
            const accountRole = isAdminAccount ? 'Administrador' : profile.role === 'courier' ? 'Entregador' : 'Parceiro';
            const courier = couriers.find(item => item.user_id === profile.id);
            const pending = profile.account_status === 'pending'
                || (profile.role === 'courier' && !blocked && courier?.approval_status !== 'approved');
            const needsDocuments = profile.role === 'courier' && !courier?.document_paths?.length;
            const statusLabel = blocked ? 'Bloqueado' : pending ? 'Pendente' : 'Aprovado';
            const statusClass = blocked ? 'bg-rose-50 text-rose-700' : pending ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700';
            const roleClass = isAdminAccount
                ? 'bg-violet-50 text-violet-700'
                : profile.role === 'courier' ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-700';
            const vehicleLabel = courier?.vehicle_type === 'motorcycle' ? 'Motocicleta' : courier?.vehicle_type === 'bicycle' ? 'Bicicleta' : '—';
            const actions = isAdminAccount
                ? '<span class="text-xs text-slate-400">Protegido</span>'
                : `${pending ? `<button data-approve-account-id="${escapeHtml(profile.id)}" class="mr-2 text-xs font-semibold text-emerald-700 underline disabled:cursor-not-allowed disabled:opacity-50" ${isSelf || needsDocuments ? 'disabled' : ''} ${needsDocuments ? 'title="O entregador precisa enviar documentos antes da aprovação."' : ''}>Aprovar</button>` : ''}<button data-account-id="${escapeHtml(profile.id)}" data-blocked="${blocked}" class="mr-2 text-xs font-semibold ${blocked ? 'text-emerald-700' : 'text-rose-700'} underline disabled:cursor-not-allowed disabled:opacity-50" ${isSelf ? 'disabled' : ''}>${blocked ? 'Desbloquear' : 'Bloquear/Recusar'}</button><button data-delete-user-id="${escapeHtml(profile.id)}" class="rounded-md bg-rose-700 px-2.5 py-1.5 text-xs font-bold text-white transition hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-50" ${isSelf ? 'disabled' : ''}>Excluir</button>`;
            return `<tr data-admin-user-row data-user-name="${escapeHtml(profile.full_name)}" data-user-email="${escapeHtml(profile.email)}" data-user-role="${isAdminAccount ? 'admin' : profile.role}" class="border-b border-slate-100 transition hover:bg-slate-50"><td class="whitespace-nowrap px-3 py-3 font-semibold text-slate-800">${escapeHtml(profile.full_name)}</td><td class="px-3 py-3 text-slate-600">${escapeHtml(profile.email)}</td><td class="px-3 py-3"><span class="inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold ${roleClass}">${accountRole}</span></td><td class="px-3 py-3 text-slate-600">${vehicleLabel}</td><td class="px-3 py-3"><span class="inline-flex rounded-full px-2.5 py-1 text-[10px] font-semibold ${statusClass}">${statusLabel}${blocked && profile.block_reason ? `: ${escapeHtml(profile.block_reason)}` : ''}</span></td><td class="whitespace-nowrap px-3 py-3">${actions}</td></tr>`;
        }).join('');
        const noUsersRow = document.createElement('tr');
        noUsersRow.id = 'admin-user-no-results';
        noUsersRow.className = 'hidden';
        noUsersRow.innerHTML = '<td colspan="6" class="px-3 py-8 text-center text-sm text-slate-500">Nenhum usuário corresponde aos filtros.</td>';
        usersBody.appendChild(noUsersRow);
        usersBody.querySelectorAll('[data-approve-account-id]').forEach(button => button.addEventListener('click', () => aprovarContaAdmin(button.dataset.approveAccountId).catch(error => fail(error, 'Não foi possível aprovar o cadastro'))));
        usersBody.querySelectorAll('[data-account-id]').forEach(button => button.addEventListener('click', () => alterarBloqueioConta(button.dataset.accountId, button.dataset.blocked !== 'true').catch(error => fail(error, 'Não foi possível atualizar o painel administrativo'))));
        usersBody.querySelectorAll('[data-delete-user-id]').forEach(button => button.addEventListener('click', () => excluirContaAdmin(button.dataset.deleteUserId).catch(error => fail(error, 'Não foi possível excluir a conta'))));
        filtrarUsuariosAdmin();
        const namesById = new Map(allProfiles.map(profile => [profile.id, profile.full_name]));
        document.getElementById('admin-ratings-list').innerHTML = ratings.length ? ratings.map(rating => `
            <article class="border-b border-slate-100 pb-3 text-sm">
                <div class="flex flex-wrap justify-between gap-2"><strong class="text-amber-600">${'★'.repeat(rating.stars)}${'☆'.repeat(5 - rating.stars)}</strong><span class="text-xs text-slate-400">${new Date(rating.created_at).toLocaleString('pt-BR')}</span></div>
                <p class="text-xs text-slate-600 mt-1">Parceiro: ${escapeHtml(namesById.get(rating.client_id) || 'Conta')} · Entregador: ${escapeHtml(namesById.get(rating.courier_id) || 'Conta')} · Pedido ${escapeHtml(rating.order_id.slice(0, 8).toUpperCase())}</p>
                <p class="text-sm text-slate-700 mt-1">${escapeHtml(rating.comment || 'Sem comentário.')}</p>
            </article>
        `).join('') : '<p class="text-xs text-slate-500">Nenhuma avaliação recebida.</p>';
        document.getElementById('admin-activity-list').innerHTML = activities.length ? activities.map(activity => `
            <article class="border-b border-slate-100 pb-2 text-xs">
                <p><strong>${escapeHtml(activity.action)}</strong> · ${escapeHtml(activity.target_type)} ${escapeHtml(activity.target_id || '')}</p>
                <p class="text-slate-500">${escapeHtml(namesById.get(activity.admin_id) || 'Administrador')} · ${new Date(activity.created_at).toLocaleString('pt-BR')}</p>
                <p class="text-slate-500">${escapeHtml(JSON.stringify(activity.details || {}))}</p>
            </article>
        `).join('') : '<p class="text-xs text-slate-500">Nenhuma atividade registrada.</p>';
        carregarTarifasNoForm();
        await carregarPagamentosAdmin(allProfiles);
    }

    async function carregarDashboardAdmin() {
        if (!roleIsAdmin()) return;
        const button = document.getElementById('admin-refresh-button');
        const icon = document.getElementById('admin-refresh-icon');
        const label = document.getElementById('admin-refresh-label');
        if (button) button.disabled = true;
        if (icon) icon.classList.add('fa-spin');
        if (label) label.textContent = 'Atualizando...';
        try {
            await carregarDadosDashboardAdmin();
            const updatedAt = document.getElementById('admin-last-updated');
            if (updatedAt) updatedAt.textContent = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(new Date());
        } finally {
            if (button) button.disabled = false;
            if (icon) icon.classList.remove('fa-spin');
            if (label) label.textContent = 'Atualizar painel';
        }
    }

    function filtrarUsuariosAdmin() {
        const search = document.getElementById('admin-user-search')?.value.trim().toLocaleLowerCase('pt-BR') || '';
        const selectedRole = document.getElementById('admin-user-role-filter')?.value || 'all';
        const rows = Array.from(document.querySelectorAll('#lista-usuarios-admin [data-admin-user-row]'));
        let visibleCount = 0;
        rows.forEach(row => {
            const searchableText = `${row.dataset.userName} ${row.dataset.userEmail}`.toLocaleLowerCase('pt-BR');
            const visible = searchableText.includes(search)
                && (selectedRole === 'all' || row.dataset.userRole === selectedRole);
            row.classList.toggle('hidden', !visible);
            if (visible) visibleCount += 1;
        });
        document.getElementById('admin-user-no-results')?.classList.toggle('hidden', visibleCount > 0);
        const count = document.getElementById('admin-user-count');
        if (count) {
            count.textContent = search || selectedRole !== 'all'
                ? `${visibleCount} de ${rows.length} usuários`
                : `${rows.length} usuários na lista`;
        }
    }

    async function carregarPedidosAdmin(reset) {
        if (!roleIsAdmin()) return;
        if (reset) {
            app.adminOrderOffset = 0;
            app.adminOrders = [];
        }
        const selectedFilter = document.getElementById('admin-order-filter').value;
        let request = app.client.from('delivery_orders')
            .select('*', { count: 'exact' })
            .order('created_at', { ascending: false })
            .range(app.adminOrderOffset, app.adminOrderOffset + app.adminOrderPageSize - 1);
        if (selectedFilter === 'active') request = request.in('status', ACTIVE_STATUSES);
        else if (selectedFilter !== 'all') request = request.eq('status', selectedFilter);
        const { data, count, error } = await request;
        if (error) throw error;
        app.adminOrders = reset ? (data || []) : app.adminOrders.concat(data || []);
        app.adminOrderTotal = count || 0;
        app.adminOrderOffset = app.adminOrders.length;
        renderAdminOrders();
        document.getElementById('admin-orders-load-more').classList.toggle('hidden', app.adminOrders.length >= app.adminOrderTotal);
    }

    function renderAdminOrders() {
        const orderBody = document.getElementById('lista-pedidos-admin');
        orderBody.innerHTML = app.adminOrders.map(order => `
            <tr>
                <td class="py-2 px-3 font-bold">${escapeHtml(order.id.slice(0, 8).toUpperCase())}</td>
                <td class="py-2 px-3">${escapeHtml(app.adminProfileById.get(order.client_id)?.full_name || 'Parceiro')}</td>
                <td class="py-2 px-3">${escapeHtml(app.adminProfileById.get(order.courier_id)?.full_name || '—')}</td>
                <td class="py-2 px-3">${order.vehicle_type === 'motorcycle' ? 'Motocicleta' : 'Bicicleta'}</td>
                <td class="py-2 px-3">${money(order.total_amount)}</td>
                <td class="py-2 px-3">${escapeHtml(STATUS_LABELS[order.status] || order.status)}</td>
                <td class="py-2 px-3">
                    <button data-order-id="${escapeHtml(order.id)}" class="text-brand-700 underline">Ver</button>
                    <button data-order-delete-id="${escapeHtml(order.id)}" class="ml-2 text-rose-700 underline">Excluir</button>
                </td>
            </tr>
        `).join('');
        orderBody.querySelectorAll('[data-order-id]').forEach(button => button.addEventListener('click', () => mostrarDetalhesPedidoAdmin(button.dataset.orderId)));
        orderBody.querySelectorAll('[data-order-delete-id]').forEach(button => button.addEventListener('click', () => {
            button.disabled = true;
            excluirPedidoAdmin(button.dataset.orderDeleteId)
                .catch(error => fail(error, 'Não foi possível excluir o pedido'))
                .finally(() => {
                    if (button.isConnected) button.disabled = false;
                });
        }));
    }

    async function filtrarPedidosAdmin() {
        try {
            await carregarPedidosAdmin(true);
        } catch (error) {
            fail(error, 'Não foi possível filtrar os pedidos administrativos');
        }
    }

    async function excluirPedidoAdmin(orderId) {
        if (!roleIsAdmin() || !orderId) return;
        const order = app.adminOrders.find(item => item.id === orderId);
        if (!order) return;
        const orderLabel = orderId.slice(0, 8).toUpperCase();
        if (!confirm(`Excluir permanentemente o pedido ${orderLabel}? A exclusão removerá o pedido do painel de gestão e do banco de dados Supabase, incluindo os registros dependentes, e não poderá ser desfeita.`)) return;

        const { error } = await app.client.rpc('admin_delete_delivery_order', { p_order_id: orderId });
        if (error) throw error;

        app.adminOrders = app.adminOrders.filter(item => item.id !== orderId);
        app.adminOrderTotal = Math.max(0, app.adminOrderTotal - 1);
        app.adminOrderOffset = app.adminOrders.length;
        renderAdminOrders();
        document.getElementById('admin-orders-load-more').classList.toggle('hidden', app.adminOrders.length >= app.adminOrderTotal);

        await carregarDashboardAdmin();
        showMessage('Pedido excluído permanentemente.', 'success');
    }

    async function carregarMaisPedidosAdmin() {
        try {
            await carregarPedidosAdmin(false);
        } catch (error) {
            fail(error, 'Não foi possível carregar mais pedidos');
        }
    }

    function mostrarDetalhesPedidoAdmin(orderId) {
        const order = app.adminOrders.find(item => item.id === orderId);
        if (!order || !roleIsAdmin()) return;
        const fields = [
            ['Pedido', order.id],
            ['Parceiro', app.adminProfileById.get(order.client_id)?.full_name || order.client_id],
            ['Entregador', order.courier_id ? app.adminProfileById.get(order.courier_id)?.full_name || order.courier_id : 'Ainda não atribuído'],
            ['Status', STATUS_LABELS[order.status] || order.status],
            ['Coleta', order.pickup_address],
            ['Destino', order.dropoff_address],
            ['Descrição', order.description],
            ['Instruções', order.notes || 'Nenhuma'],
            ['Veículo', order.vehicle_type === 'motorcycle' ? 'Motocicleta' : 'Bicicleta'],
            ['Distância', `${Number(order.distance_km).toLocaleString('pt-BR')} km`],
            ['Valor total', money(order.total_amount)],
            ['Repasse ao entregador', money(order.courier_amount)],
            ['Criado em', new Date(order.created_at).toLocaleString('pt-BR')],
            ['Concluído em', order.delivered_at ? new Date(order.delivered_at).toLocaleString('pt-BR') : '—']
        ];
        const details = document.getElementById('admin-order-details');
        details.innerHTML = fields.map(([label, value]) =>
            `<p><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</p>`
        ).join('');
        const gpsSection = document.createElement('section');
        gpsSection.className = 'mt-4 space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-4';
        const gpsHeading = document.createElement('h3');
        gpsHeading.className = 'font-bold text-slate-900';
        gpsHeading.textContent = 'Confirmação da entrega via GPS';
        gpsSection.appendChild(gpsHeading);

        const appendGpsDetail = (label, value) => {
            const line = document.createElement('p');
            const labelElement = document.createElement('strong');
            labelElement.textContent = `${label}: `;
            line.append(labelElement, document.createTextNode(value));
            gpsSection.appendChild(line);
            return line;
        };
        const gpsStatusLabel = order.delivery_gps_status === 'confirmed'
            ? 'Confirmada via GPS'
            : order.delivery_gps_status === 'unavailable'
                ? 'GPS indisponível / não permitido'
                : order.status === 'delivered'
                    ? 'Sem dados de GPS (pedido antigo ou atualização SQL pendente)'
                    : 'Entrega ainda não finalizada';
        appendGpsDetail('Status', gpsStatusLabel);
        const deliveredAt = order.delivered_at && Number.isFinite(Date.parse(order.delivered_at))
            ? new Date(order.delivered_at).toLocaleString('pt-BR')
            : '—';
        appendGpsDetail('Finalizada em', deliveredAt);
        const gpsConfirmedAt = order.delivery_gps_confirmed_at && Number.isFinite(Date.parse(order.delivery_gps_confirmed_at))
            ? new Date(order.delivery_gps_confirmed_at).toLocaleString('pt-BR')
            : 'Não registrado';
        appendGpsDetail('GPS capturado em', gpsConfirmedAt);

        const hasSavedDistance = order.delivery_destination_distance_m !== null
            && order.delivery_destination_distance_m !== undefined
            && order.delivery_destination_distance_m !== '';
        const distanceMeters = hasSavedDistance ? Number(order.delivery_destination_distance_m) : NaN;
        const distanceLabel = Number.isFinite(distanceMeters) && distanceMeters >= 0
            ? distanceMeters >= 1000
                ? `${(distanceMeters / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} km`
                : `${distanceMeters.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} m`
            : order.delivery_gps_status === 'confirmed'
                ? 'Não calculada (coordenadas do destino indisponíveis)'
                : 'Não disponível';
        appendGpsDetail('Distância até o destino', distanceLabel);

        const deliveryCoordinates = getValidCourierCoordinates(order.delivery_gps_latitude, order.delivery_gps_longitude);
        if (deliveryCoordinates) {
            const coordinateText = deliveryCoordinates.join(', ');
            appendGpsDetail('Coordenadas da entrega', coordinateText);
            const mapLink = document.createElement('a');
            mapLink.className = 'inline-flex font-semibold text-brand-700 underline hover:text-brand-800';
            mapLink.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coordinateText)}`;
            mapLink.target = '_blank';
            mapLink.rel = 'noopener noreferrer';
            mapLink.textContent = 'Abrir localização no Google Maps';
            gpsSection.appendChild(mapLink);
        } else {
            appendGpsDetail('Coordenadas da entrega', 'Não disponíveis');
        }
        details.appendChild(gpsSection);
        const modal = document.getElementById('admin-order-modal');
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }

    function fecharDetalhesPedidoAdmin() {
        const modal = document.getElementById('admin-order-modal');
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }

    async function abrirDocumentoEntregador(path) {
        const documentWindow = window.open('about:blank', '_blank');
        if (!documentWindow) throw new Error('Permita a abertura de janelas para visualizar os documentos.');
        try {
            const { data, error } = await app.client.storage.from(DOCUMENT_BUCKET).createSignedUrl(path, 60);
            if (error) throw error;
            documentWindow.opener = null;
            documentWindow.location = data.signedUrl;
        } catch (error) {
            documentWindow.close();
            throw error;
        }
    }

    async function revisarCadastroEntregador(userId, decision) {
        const reason = decision === 'rejected' || decision === 'suspended'
            ? prompt(decision === 'suspended' ? 'Informe o motivo da suspensão:' : 'Informe o motivo da recusa para o entregador:')
            : null;
        if ((decision === 'rejected' || decision === 'suspended') && !reason?.trim()) {
            showMessage('Informe o motivo da ação administrativa.', 'error');
            return;
        }
        const { error } = await app.client.rpc('review_courier_profile', {
            p_user_id: userId,
            p_decision: decision,
            p_reason: decision === 'rejected' || decision === 'suspended' ? reason.trim().slice(0, 500) : null
        });
        if (error) {
            fail(error, 'Não foi possível revisar o cadastro');
            return;
        }
        await carregarDashboardAdmin();
        const messages = {
            approved: 'Entregador aprovado ou reativado.',
            rejected: 'Cadastro recusado com o motivo informado.',
            suspended: 'Entregador suspenso e removido do modo online.'
        };
        showMessage(messages[decision], 'success');
    }

    async function alterarBloqueioConta(userId, block) {
        if (!roleIsAdmin() || userId === app.user.id) return;
        const reason = block ? prompt('Informe o motivo do bloqueio da conta:') : null;
        if (block && !reason?.trim()) {
            showMessage('Informe o motivo para bloquear a conta.', 'error');
            return;
        }
        if (!block && !confirm('Deseja desbloquear esta conta?')) return;
        const { error } = await app.client.rpc('admin_set_account_blocked', {
            p_user_id: userId,
            p_blocked: block,
            p_reason: reason?.trim().slice(0, 500) || null
        });
        if (error) {
            fail(error, 'Não foi possível alterar o bloqueio da conta');
            return;
        }
        await carregarDashboardAdmin();
        showMessage(block ? 'Conta bloqueada.' : 'Conta desbloqueada.', 'success');
    }

    async function aprovarContaAdmin(userId) {
        if (!roleIsAdmin() || userId === app.user.id) return;
        const { error } = await app.client.rpc('admin_approve_user', { p_user_id: userId });
        if (error) {
            fail(error, 'Não foi possível aprovar o cadastro');
            return;
        }
        await carregarDashboardAdmin();
        showMessage('Cadastro aprovado. O status foi atualizado no Supabase.', 'success');
    }

    async function excluirContaAdmin(userId, confirmationMessage) {
        if (!roleIsAdmin() || !userId || userId === app.user.id) return;
        const profile = app.adminProfileById.get(userId);
        if (profile && isAdminEmail(profile.email)) {
            showMessage('Contas administrativas não podem ser excluídas.', 'error');
            return;
        }
        if (!confirm(confirmationMessage || 'Tem certeza que deseja excluir permanentemente esta conta? Esta ação não pode ser desfeita.')) return;

        const storage = app.client.storage.from(DOCUMENT_BUCKET);
        const paths = [];
        const pageSize = 100;
        let offset = 0;
        while (true) {
            const { data, error } = await storage.list(userId, { limit: pageSize, offset });
            if (error) throw error;
            const entries = data || [];
            entries.filter(entry => entry.id).forEach(entry => paths.push(`${userId}/${entry.name}`));
            if (entries.length < pageSize) break;
            offset += entries.length;
        }
        const { error: deleteError } = await app.client.rpc('admin_delete_user', { p_user_id: userId });
        if (deleteError) throw deleteError;

        let documentCleanupError = null;
        for (let index = 0; index < paths.length; index += pageSize) {
            const { error } = await storage.remove(paths.slice(index, index + pageSize));
            if (error) {
                documentCleanupError = error;
                break;
            }
        }
        await carregarDashboardAdmin();
        if (documentCleanupError) {
            console.error('A conta foi excluída, mas não foi possível remover todos os documentos anexos.', documentCleanupError);
            showMessage(`A conta foi excluída, mas não foi possível remover todos os documentos anexos: ${documentCleanupError.message || 'erro inesperado'}`, 'error');
            return;
        }
        showMessage('Conta excluída permanentemente.', 'success');
    }

    async function carregarPagamentosAdmin(profiles) {
        const container = document.getElementById('admin-courier-earnings');
        const { data, error } = await app.client.from('courier_earnings').select('*').eq('status', 'pending').order('created_at', { ascending: true }).limit(50);
        if (error) throw error;
        if (!data.length) {
            container.innerHTML = '<p class="text-xs text-slate-500">Nenhum pagamento pendente.</p>';
            return;
        }
        const names = new Map(profiles.map(profile => [profile.id, profile.full_name]));
        container.innerHTML = data.map(item => `<div class="flex items-center justify-between gap-3 border-b pb-2 text-sm"><div><strong>${escapeHtml(names.get(item.courier_id) || 'Entregador')}</strong><p class="text-xs text-slate-500">Pedido ${escapeHtml(item.order_id.slice(0, 8).toUpperCase())} · ${money(item.amount)}</p></div><button data-pay-id="${escapeHtml(item.id)}" class="text-xs bg-emerald-600 text-white px-3 py-2 rounded-lg">Confirmar pagamento</button></div>`).join('');
        container.querySelectorAll('[data-pay-id]').forEach(button => button.addEventListener('click', () => confirmarPagamento(button.dataset.payId).catch(error => fail(error, 'Não foi possível atualizar o painel administrativo'))));
    }

    async function confirmarPagamento(id) {
        if (!confirm('Confirma que o pagamento ao entregador foi realizado?')) return;
        const { error } = await app.client.rpc('mark_courier_earning_paid', { p_earning_id: id });
        if (error) {
            fail(error, 'Não foi possível confirmar o pagamento');
            return;
        }
        await carregarDashboardAdmin();
        showMessage('Pagamento marcado como concluído.', 'success');
    }

    async function renderBadgeStatus(status) {
        const label = STATUS_LABELS[status] || status;
        return `<span class="bg-slate-100 text-slate-700 text-[10px] font-bold px-2 py-0.5 rounded">${escapeHtml(label)}</span>`;
    }

    function atualizarCamposVeiculo() {
        updateVehicleFields();
    }

    window.openAuthModal = openAuthModal;
    window.closeAuthModal = safely(closeAuthModal, 'Não foi possível fechar a recuperação de senha');
    window.definirModoAuth = definirModoAuth;
    window.abrirRecuperacaoSenha = abrirRecuperacaoSenha;
    window.voltarAoLogin = executarAcaoRecuperacao(voltarAoLogin, 'Não foi possível voltar ao login');
    window.enviarCodigoRecuperacao = executarAcaoRecuperacao(enviarCodigoRecuperacao, 'Não foi possível enviar o código de recuperação');
    window.verificarCodigoRecuperacao = executarAcaoRecuperacao(verificarCodigoRecuperacao, 'Não foi possível validar o código');
    window.salvarNovaSenha = executarAcaoRecuperacao(salvarNovaSenha, 'Não foi possível salvar a nova senha');
    window.startCourierSignup = startCourierSignup;
    window.atualizarCamposCadastroAuth = atualizarCamposCadastroAuth;
    window.atualizarEstadoAceiteTermos = atualizarEstadoAceiteTermos;
    window.openLegalDocument = openLegalDocument;
    window.closeLegalDocument = closeLegalDocument;
    window.enviarFormularioAuth = enviarFormularioAuth;
    window.handleAuthButton = safely(handleAuthButton, 'Não foi possível sair da conta');
    window.switchTab = tab => switchTab(tab).catch(error => fail(error, 'Não foi possível abrir esta área'));
    window.selecionarAbaAdmin = section => selecionarAbaAdmin(section, true);
    window.criarPedido = criarPedido;
    window.atualizarEntregaProgramada = atualizarEntregaProgramada;
    window.cancelarPedido = safely(cancelarPedido, 'Não foi possível cancelar o pedido');
    window.carregarPedidosCliente = () => carregarPedidosCliente().catch(error => fail(error, 'Erro ao carregar pedidos'));
    window.carregarTarifasNoForm = carregarTarifasNoForm;
    window.atualizarEstimativa = atualizarEstimativa;
    window.salvarTarifas = safely(salvarTarifas, 'Não foi possível salvar as tarifas');
    window.selecionarVeiculo = function (type) {
        app.selectedVehicle = type === 'bicicleta' ? 'bicycle' : 'motorcycle';
        document.getElementById('card-moto').className = type === 'moto'
            ? 'cursor-pointer border-2 border-brand-500 bg-brand-50/50 p-3 rounded-xl flex items-center space-x-3 transition'
            : 'cursor-pointer border border-slate-200 p-3 rounded-xl flex items-center space-x-3 transition hover:border-slate-300';
        document.getElementById('card-bike').className = type === 'bicicleta'
            ? 'cursor-pointer border-2 border-brand-500 bg-brand-50/50 p-3 rounded-xl flex items-center space-x-3 transition'
            : 'cursor-pointer border border-slate-200 p-3 rounded-xl flex items-center space-x-3 transition hover:border-slate-300';
        atualizarEstimativa();
    };
    window.carregarDashboardAdmin = () => carregarDashboardAdmin().catch(error => fail(error, 'Erro ao carregar o painel administrativo'));
    window.filtrarUsuariosAdmin = filtrarUsuariosAdmin;
    window.filtrarPedidosAdmin = filtrarPedidosAdmin;
    window.carregarMaisPedidosAdmin = carregarMaisPedidosAdmin;
    window.fecharDetalhesPedidoAdmin = fecharDetalhesPedidoAdmin;
    window.carregarPedidosDisponiveisEntregador = () => carregarPedidosDisponiveisEntregador().catch(error => fail(error, 'Erro ao carregar solicitações'));
    window.carregarEntregaAtivaEntregador = () => carregarEntregaAtivaEntregador().catch(error => fail(error, 'Erro ao carregar entrega ativa'));
    window.selecionarAbaEntregador = selecionarAbaEntregador;
    window.carregarPainelEntregador = () => carregarPainelEntregador().catch(error => fail(error, 'Erro ao carregar área do entregador'));
    window.salvarPerfilEntregador = safely(salvarPerfilEntregador, 'Não foi possível salvar o cadastro');
    window.atualizarCamposVeiculo = atualizarCamposVeiculo;
    window.toggleOnlineEntregador = safely(toggleOnlineEntregador, 'Não foi possível alterar a disponibilidade');
    window.aceitarPedido = safely(aceitarPedido, 'Não foi possível aceitar a solicitação');
    window.recusarPedido = safely(recusarPedido, 'Não foi possível recusar a solicitação');
    window.avancarStatus = safely(avancarStatus, 'Não foi possível atualizar a entrega');
    window.avaliarEntregador = safely(avaliarEntregador, 'Não foi possível registrar a avaliação');
    window.revisarCadastroEntregador = safely(revisarCadastroEntregador, 'Não foi possível revisar o cadastro');
    window.abrirDocumentoEntregador = safely(abrirDocumentoEntregador, 'Não foi possível abrir o documento');
    window.confirmarPagamento = safely(confirmarPagamento, 'Não foi possível confirmar o pagamento');
    window.renderBadgeStatus = status => `<span class="bg-slate-100 text-slate-700 text-[10px] font-bold px-2 py-0.5 rounded">${escapeHtml(STATUS_LABELS[status] || status)}</span>`;
    window.addEventListener('courier:show-offer', showNextCourierOffer);
    window.efetuarLogin = enviarFormularioAuth;
    window.salvarDados = function () {};
    window.atualizarDisponibilidadeEntregador = function () {
        const toggle = document.getElementById('toggle-online');
        const status = document.getElementById('status-online-text');
        if (toggle && status) {
            toggle.checked = Boolean(app.courier?.is_online && app.courier?.approval_status === 'approved');
            status.textContent = toggle.checked ? 'ONLINE' : 'OFFLINE';
            atualizarBotaoStatusEntregador(toggle.checked);
        }
    };

    window.addEventListener('DOMContentLoaded', () => {
        atualizarEntregaProgramada(false);
        window.addEventListener('pointerdown', prepareCourierOfferAudio, { passive: true });
        window.addEventListener('touchstart', prepareCourierOfferAudio, { passive: true });
        window.addEventListener('keydown', prepareCourierOfferAudio);
        window.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !document.getElementById('legal-document-modal').classList.contains('hidden')) {
                closeLegalDocument();
            }
        });
        const passwordField = document.getElementById('auth-password');
        const passwordToggle = document.getElementById('auth-password-toggle');
        passwordToggle.addEventListener('click', () => {
            const showPassword = passwordField.type === 'password';
            passwordField.type = showPassword ? 'text' : 'password';
            passwordToggle.setAttribute('aria-label', showPassword ? 'Ocultar senha' : 'Mostrar senha');
            passwordToggle.setAttribute('aria-pressed', String(showPassword));
            passwordToggle.querySelector('i').classList.toggle('fa-eye', !showPassword);
            passwordToggle.querySelector('i').classList.toggle('fa-eye-slash', showPassword);
        });
        initialize().catch(error => fail(error, 'Não foi possível iniciar o sistema'));
    });
})();
