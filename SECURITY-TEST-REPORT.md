# Static Security Build Checks

- PASS — no hardcoded super-admin key
- PASS — no hardcoded master registry ID
- PASS — no anyone-with-link sharing
- PASS — private Drive access only
- PASS — session middleware present
- PASS — role-based action checks present
- PASS — admin hash migration present
- PASS — staff PIN required
- PASS — server-side geofence check
- PASS — API URL query override disabled
- PASS — login errors are not retried
- PASS — frontend session tokens used

JavaScript syntax was checked with Node.js for `backend/Code.gs` (as JavaScript) and all `site/*.js` files. These are static checks only; they do not execute Apps Script services or constitute a penetration test. A live staging deployment test is still required.
