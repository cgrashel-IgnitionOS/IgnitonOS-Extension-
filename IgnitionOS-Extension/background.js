// IgnitionOS Extension Background Service Worker
// Role: PROBE - observes, attempts, reports. Never decides success.
// API: v1.0 FROZEN - Supabase Edge Functions ONLY

// ═══════════════════════════════════════════════════════════════════
// HARD-LOCKED API CONFIGURATION - DO NOT MODIFY
// ═══════════════════════════════════════════════════════════════════
const SUPABASE_FUNCTIONS_BASE = 'https://zreexkcxxpzqkbnsbigm.supabase.co/functions/v1';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpyZWV4a2N4eHB6cWtibnNiaWdtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjYyNjU3MTQsImV4cCI6MjA4MTg0MTcxNH0.jnYuYatXU9HsnoRSX_aaD8-A4roXReJr-wZ1F3IiEnA';

const ENDPOINTS = {
  pair: '/pair-extension',
  heartbeat: '/extension-heartbeat',
  poll: '/outbox-poll',
  ack: '/outbox-ack',
  outcome: '/report-outcome',
  ingest: '/marketplace-ingest'
};
// ═══════════════════════════════════════════════════════════════════

const HEARTBEAT_INTERVAL_MS = 30000;
const POLL_INTERVAL_MS = 5000;

let state = {
  extensionId: null,
  connectionId: null,
  status: 'disconnected',
  lastHeartbeat: null,
  currentJob: null
};

// ═══════════════════════════════════════════════════════════════════
// FAIL-FAST SAFETY GUARD - Blocks ALL non-Supabase API calls
// ═══════════════════════════════════════════════════════════════════
function validateUrl(url) {
  if (!url.startsWith(SUPABASE_FUNCTIONS_BASE)) {
    const errorMsg = `[IgnitionOS] BLOCKED non-Supabase API call: ${url}`;
    console.error(errorMsg);
    throw new Error('Blocked non-Supabase API call. Extension only calls Supabase Edge Functions.');
  }
  return true;
}

async function apiFetch(endpointKey, options = {}) {
  const endpoint = ENDPOINTS[endpointKey];
  if (!endpoint) {
    throw new Error(`Unknown endpoint: ${endpointKey}`);
  }
  
  const url = `${SUPABASE_FUNCTIONS_BASE}${endpoint}`;
  
  // FAIL-FAST: Block any URL that isn't Supabase
  validateUrl(url);
  
  const headers = {
    'Content-Type': 'application/json',
    'apikey': SUPABASE_ANON_KEY,
    ...options.headers
  };
  
  console.log(`[IgnitionOS] API call: ${endpointKey} -> ${url}`);
  
  const response = await fetch(url, {
    ...options,
    headers
  });
  return response;
}
// ═══════════════════════════════════════════════════════════════════

chrome.runtime.onInstalled.addListener(async () => {
  console.log('[IgnitionOS] Extension installed');
  await initializeExtension();
  
  // Enable side panel on Facebook
  chrome.sidePanel.setOptions({
    enabled: true
  });
});

chrome.runtime.onStartup.addListener(async () => {
  console.log('[IgnitionOS] Extension started');
  await initializeExtension();
});

// Open sidebar when clicking extension icon
chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
    console.log('[IgnitionOS] Sidebar opened');
  } catch (err) {
    console.error('[IgnitionOS] Failed to open sidebar:', err);
  }
});

async function initializeExtension() {
  const stored = await chrome.storage.local.get(['extensionId', 'connectionId', 'status']);
  
  if (!stored.extensionId) {
    state.extensionId = `ext_${crypto.randomUUID().replace(/-/g, '').substring(0, 16)}`;
    await chrome.storage.local.set({ extensionId: state.extensionId });
  } else {
    state.extensionId = stored.extensionId;
  }
  
  if (stored.connectionId) {
    state.connectionId = stored.connectionId;
  }
  
  if (stored.status === 'paired' && state.connectionId) {
    state.status = 'paired';
    startHeartbeat();
    startPolling();
  }
  
  console.log('[IgnitionOS] Initialized with ID:', state.extensionId);
  console.log('[IgnitionOS] API Base (LOCKED):', SUPABASE_FUNCTIONS_BASE);
}

function startHeartbeat() {
  chrome.alarms.create('heartbeat', { periodInMinutes: 0.5 });
}

function stopHeartbeat() {
  chrome.alarms.clear('heartbeat');
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'heartbeat') {
    await sendHeartbeat();
  } else if (alarm.name === 'poll') {
    await pollForJobs();
  }
});

async function sendHeartbeat() {
  if (state.status === 'disconnected' || !state.extensionId) return;
  
  try {
    const response = await apiFetch('heartbeat', {
      method: 'POST',
      body: JSON.stringify({ extensionId: state.extensionId })
    });
    
    if (response.ok) {
      const data = await response.json();
      state.status = 'paired';
      state.lastHeartbeat = new Date().toISOString();
      await chrome.storage.local.set({ status: state.status, lastHeartbeat: state.lastHeartbeat });
      
      if (data.pending_events && data.pending_events.length > 0) {
        console.log('[IgnitionOS] Pending events:', data.pending_events);
      }
    } else if (response.status === 404) {
      state.status = 'disconnected';
      state.connectionId = null;
      await chrome.storage.local.set({ status: 'disconnected', connectionId: null });
      stopHeartbeat();
      stopPolling();
    } else {
      state.status = 'degraded';
      await chrome.storage.local.set({ status: 'degraded' });
    }
  } catch (err) {
    console.error('[IgnitionOS] Heartbeat failed:', err.message);
    state.status = 'degraded';
    await chrome.storage.local.set({ status: 'degraded' });
  }
  
  broadcastStatus();
}

function startPolling() {
  chrome.alarms.create('poll', { periodInMinutes: 0.0833 });
}

function stopPolling() {
  chrome.alarms.clear('poll');
}

async function pollForJobs() {
  if (state.status === 'disconnected' || state.currentJob) return;
  
  try {
    const response = await apiFetch('poll', {
      method: 'POST',
      body: JSON.stringify({
        extension_id: state.extensionId,
        limit: 10
      })
    });
    
    if (!response.ok) {
      if (response.status === 401) {
        state.status = 'disconnected';
        await chrome.storage.local.set({ status: 'disconnected' });
        stopPolling();
      }
      return;
    }
    
    const data = await response.json();
    
    if (data.pending_jobs && data.pending_jobs.length > 0) {
      const job = data.pending_jobs[0];
      
      const outboxIds = data.pending_jobs.map(j => j.id);
      await acknowledgeJobs(outboxIds);
      
      state.currentJob = job;
      await chrome.storage.local.set({ currentJob: job });
      console.log('[IgnitionOS] Job claimed:', job.id);
      broadcastStatus();
      
      await executeJob(job);
    }
  } catch (err) {
    console.error('[IgnitionOS] Poll failed:', err.message);
  }
}

async function acknowledgeJobs(outboxIds) {
  try {
    const response = await apiFetch('ack', {
      method: 'POST',
      body: JSON.stringify({
        extension_id: state.extensionId,
        outbox_ids: outboxIds
      })
    });
    
    if (response.ok) {
      const data = await response.json();
      console.log('[IgnitionOS] Jobs acknowledged:', data.acknowledged_count);
    } else {
      console.error('[IgnitionOS] ACK failed:', response.status);
    }
  } catch (err) {
    console.error('[IgnitionOS] ACK error:', err.message);
  }
}

async function executeJob(job) {
  try {
    const tab = await chrome.tabs.create({
      url: 'https://www.facebook.com/marketplace/create/item',
      active: true
    });
    
    await chrome.storage.local.set({ 
      pendingJob: job,
      jobTabId: tab.id 
    });
    
  } catch (err) {
    console.error('[IgnitionOS] Failed to execute job:', err.message);
    const queueItemId = job.payload?.queue_item_id;
    if (queueItemId) {
      await reportOutcome(queueItemId, 'attempt_failed', {}, err.message);
    }
  }
}

async function reportOutcome(queueItemId, attemptResult, observations, errorMessage = null) {
  try {
    const body = {
      extension_id: state.extensionId,
      queue_item_id: queueItemId,
      attempt_result: attemptResult,
      observations: observations
    };
    
    if (errorMessage) {
      body.observations.error_message = errorMessage;
    }
    
    const response = await apiFetch('outcome', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    
    if (response.ok) {
      const data = await response.json();
      console.log('[IgnitionOS] Outcome reported:', attemptResult, '-> new_status:', data.new_status);
    } else {
      console.error('[IgnitionOS] Failed to report outcome:', await response.text());
    }
  } catch (err) {
    console.error('[IgnitionOS] Report failed:', err.message);
  }
  
  state.currentJob = null;
  await chrome.storage.local.remove(['currentJob', 'pendingJob', 'jobTabId']);
  broadcastStatus();
  
  if (state.status !== 'disconnected') {
    console.log('[IgnitionOS] Resuming job polling');
  }
}

async function marketplaceIngest(listings) {
  try {
    const response = await apiFetch('ingest', {
      method: 'POST',
      body: JSON.stringify({
        extension_id: state.extensionId,
        listings: listings
      })
    });
    
    if (response.ok) {
      const data = await response.json();
      console.log('[IgnitionOS] Ingested listings:', data.ingested_count);
      return { success: true, data };
    } else {
      const err = await response.json();
      return { success: false, error: err.message };
    }
  } catch (err) {
    console.error('[IgnitionOS] Ingest failed:', err.message);
    return { success: false, error: err.message };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse);
  return true;
});

async function handleMessage(message, sender) {
  switch (message.type) {
    case 'GET_STATUS':
      return {
        extensionId: state.extensionId,
        connectionId: state.connectionId,
        status: state.status,
        lastHeartbeat: state.lastHeartbeat,
        currentJob: state.currentJob,
        apiBase: SUPABASE_FUNCTIONS_BASE
      };
    
    case 'PAIR':
      return await pairExtension(message.pairingCode);
    
    case 'UNPAIR':
      return await unpairExtension();
    
    case 'CONTENT_READY':
      const stored = await chrome.storage.local.get(['pendingJob']);
      return { job: stored.pendingJob };
    
    case 'JOB_OUTCOME':
      await reportOutcome(
        message.queueItemId,
        message.attemptResult,
        message.observations,
        message.errorMessage
      );
      return { success: true };
    
    case 'INGEST_LISTINGS':
      return await marketplaceIngest(message.listings);
    
    default:
      return { error: 'Unknown message type' };
  }
}

async function pairExtension(pairingCode) {
  // TEMP LOGGING - Prove zero mutation
  console.log('[IgnitionOS] ═══════════════════════════════════════');
  console.log('[IgnitionOS] PAIRING REQUEST - ZERO MUTATION PROOF');
  console.log('[IgnitionOS] ═══════════════════════════════════════');
  console.log('[IgnitionOS] pairing_code (raw):', pairingCode);
  console.log('[IgnitionOS] pairing_code.length:', pairingCode.length);
  console.log('[IgnitionOS] pairing_code.charCodes:', [...pairingCode].map(c => c.charCodeAt(0)));
  console.log('[IgnitionOS] extension_id:', state.extensionId);
  console.log('[IgnitionOS] Endpoint:', SUPABASE_FUNCTIONS_BASE + ENDPOINTS.pair);
  
  const requestBody = {
    pairing_code: pairingCode,
    extension_id: state.extensionId,
    browser: 'Chrome'
  };
  
  console.log('[IgnitionOS] Request body (JSON):', JSON.stringify(requestBody));
  console.log('[IgnitionOS] ═══════════════════════════════════════');
  
  try {
    const response = await apiFetch('pair', {
      method: 'POST',
      body: JSON.stringify(requestBody)
    });
    
    const responseText = await response.text();
    console.log('[IgnitionOS] Pair response status:', response.status);
    console.log('[IgnitionOS] Pair response body:', responseText);
    
    let data;
    try {
      data = JSON.parse(responseText);
    } catch (parseErr) {
      console.error('[IgnitionOS] Failed to parse response as JSON:', responseText.substring(0, 100));
      return { success: false, error: 'Invalid JSON response from server' };
    }
    
    if (!response.ok) {
      return { success: false, error: data.message || data.error || 'Pairing failed' };
    }
    
    if (!data.success || !data.connection_id) {
      return { success: false, error: 'Invalid response from server' };
    }
    
    state.connectionId = data.connection_id;
    state.status = 'paired';
    state.lastHeartbeat = new Date().toISOString();
    
    await chrome.storage.local.set({ 
      connectionId: state.connectionId,
      status: 'paired',
      lastHeartbeat: state.lastHeartbeat
    });
    
    startHeartbeat();
    startPolling();
    
    console.log('[IgnitionOS] Paired successfully! Connection ID:', data.connection_id);
    return { success: true, connectionId: data.connection_id, userId: data.user_id };
  } catch (err) {
    console.error('[IgnitionOS] Pair error:', err);
    return { success: false, error: err.message };
  }
}

async function unpairExtension() {
  state.status = 'disconnected';
  state.connectionId = null;
  state.currentJob = null;
  
  stopHeartbeat();
  stopPolling();
  
  await chrome.storage.local.set({ status: 'disconnected', connectionId: null });
  await chrome.storage.local.remove(['currentJob', 'pendingJob', 'jobTabId']);
  
  return { success: true };
}

function broadcastStatus() {
  chrome.runtime.sendMessage({
    type: 'STATUS_UPDATE',
    status: state.status,
    connectionId: state.connectionId,
    currentJob: state.currentJob,
    lastHeartbeat: state.lastHeartbeat
  }).catch(() => {});
}

initializeExtension();
