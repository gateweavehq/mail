import type { ReactNode } from "react";
import { AuthPage } from "#/components/auth-page";
import { OperatorContact } from "#/components/operator-contact";
import type { LegalLinks } from "#/lib/legal";

/**
 * After a reset link was asked for. The link may never arrive (a refused address, a spam folder), so
 * the page names the way to a person where the deployment has one.
 */
export function ResetSent({
	sentTo,
	legal,
	back,
}: {
	sentTo: string;
	legal: LegalLinks | undefined;
	back: ReactNode;
}) {
	return (
		<AuthPage
			legal={legal}
			title="Check your email"
			description={
				<>
					If <span className="text-foreground">{sentTo}</span> has an account, we sent it a link to
					choose a new password. The link works for one hour.
				</>
			}
		>
			<OperatorContact links={legal} lead="Nothing arrived? Check your spam folder, or" />
			{back}
		</AuthPage>
	);
}
