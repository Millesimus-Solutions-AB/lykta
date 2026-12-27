/* "Install on this phone": Android/desktop Chrome offer a real install prompt; iPhone needs Share → Add to Home Screen. */
let deferred = $state<any>(null);
let installed = $state(false);

export function watchInstall() {
	if (typeof window === 'undefined') return;
	installed = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
	window.addEventListener('beforeinstallprompt', (e) => {
		e.preventDefault(); // show our own button instead of the browser's banner
		deferred = e;
	});
	window.addEventListener('appinstalled', () => {
		installed = true;
		deferred = null;
	});
}

export const install = {
	get installed() {
		return installed;
	},
	get canPrompt() {
		return !!deferred;
	},
	get isIOS() {
		return typeof navigator !== 'undefined' &&
			(/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1 && !/Android/.test(navigator.userAgent)));
	},
	async prompt() {
		if (!deferred) return;
		deferred.prompt();
		await deferred.userChoice.catch(() => null);
		deferred = null;
	}
};
