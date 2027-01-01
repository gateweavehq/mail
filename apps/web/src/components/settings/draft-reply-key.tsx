import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { useWorkspace } from "#/components/workspace/context";
import { authClient } from "#/lib/auth-client";
import { toastError } from "#/lib/toast-error";

export function DraftReplyKey({
	agentId,
	mailbox,
}: {
	agentId: string;
	mailbox: { id: string; name: string };
}) {
	const { id: workspaceId } = useWorkspace();
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [pending, setPending] = useState(false);
	const [secret, setSecret] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	function close() {
		setOpen(false);
		setSecret(null);
		setError(null);
	}

	async function issue() {
		setPending(true);
		setError(null);
		try {
			const result = await authClient.agents.createKey({
				agentId,
				scope: "draft-replies",
				mailboxId: mailbox.id,
			});
			if (result.error || !result.data) {
				setError(
					result.error?.code === "SESSION_NOT_FRESH"
						? "Sign in again before creating a key."
						: (result.error?.message ?? "Could not create the draft-replies key."),
				);
				return;
			}
			setSecret(result.data.secret);
			void router.invalidate();
		} catch {
			setError(
				"Could not confirm whether the key was created. Check the agent's keys before retrying.",
			);
		} finally {
			setPending(false);
		}
	}

	return (
		<>
			<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
				Draft-replies key
			</Button>
			<Dialog open={open} onOpenChange={(value) => !value && !pending && close()}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Draft replies for {mailbox.name}</DialogTitle>
						<DialogDescription>
							This key reads incoming messages in this inbox and holds replies for approval.
						</DialogDescription>
					</DialogHeader>
					<dl className="space-y-2 break-all text-sm">
						<div>
							<dt>Mail workspace ID</dt>
							<dd>
								<code>{workspaceId}</code>
							</dd>
						</div>
						<div>
							<dt>Mail mailbox ID</dt>
							<dd>
								<code>{mailbox.id}</code>
							</dd>
						</div>
					</dl>
					{secret && (
						<div className="space-y-2">
							<p className="text-sm">
								Save the key as a secret in the drafting agent's Mail connection. Mail only shows it
								here.
							</p>
							<Input
								readOnly
								value={secret}
								aria-label="Draft-replies key"
								onFocus={(event) => event.currentTarget.select()}
							/>
							<Button
								variant="outline"
								onClick={() =>
									void (async () => {
										try {
											await navigator.clipboard.writeText(secret);
											toast.success("Key copied");
										} catch {
											toastError("Select the key and copy it manually");
										}
									})()
								}
							>
								Copy key
							</Button>
						</div>
					)}
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button variant="outline" disabled={pending} onClick={close}>
							{secret ? "Done" : "Cancel"}
						</Button>
						{!secret && (
							<Button disabled={pending} onClick={() => void issue()}>
								Create key
							</Button>
						)}
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
