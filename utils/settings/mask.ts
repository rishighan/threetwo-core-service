/** Helpers for redacting secrets before they leave the service. */

const URI_WITH_SCHEME = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/i;

/**
 * Replace the password in a URI's userinfo with `***`.
 * Returns undefined for undefined/empty input and "(set)" when the value
 * cannot be recognised as a URI (so nothing sensitive is echoed back).
 */
export const maskUri = (uri: string | undefined): string | undefined => {
	if (uri === undefined || uri === "") return undefined;
	const match = URI_WITH_SCHEME.exec(uri);
	if (!match) return "(set)";
	const [, scheme, authority, rest] = match;
	const at = authority.lastIndexOf("@");
	if (at === -1) return uri;
	const userinfo = authority.slice(0, at);
	const colon = userinfo.indexOf(":");
	if (colon === -1) return uri;
	return `${scheme}${userinfo.slice(0, colon)}:***${authority.slice(at)}${rest}`;
};

/** Report only whether a secret is configured, never its value. */
export const maskSecretString = (v: string | undefined): "(set)" | "(not set)" =>
	v ? "(set)" : "(not set)";
