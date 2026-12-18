import { broadcastResponseToMainFrame } from '@azure/msal-browser/redirect-bridge';

/**
 * Microsoft sign-in popup landing page. It only hands the authorization response back to the
 * opener through MSAL's redirect bridge and persists nothing itself.
 */
const status = document.getElementById('status');

broadcastResponseToMainFrame().catch(() => {
  if (status) status.textContent = 'Sign-in could not be completed. You can close this window.';
});
