# Magic Hand UI updates

After frontend changes, verify the affected interactions and build the production UI. Publish the verified frontend assets first and switch the served HTML last, without restarting the backend. Keep `public/ui-refresh.js` connected so idle tabs automatically pick up changed JS or CSS. Never discard unsent input or attachments. If another task is changing the same build, isolate the release or wait; do not publish its unfinished changes. Verify the served version and report any rollout that could not be checked.
