import { Link, useRouter } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { LiveButton } from "#/components/live-button";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "#/components/ui/dialog";
import { Label } from "#/components/ui/label";
import { accessSummary } from "#/components/workspace/mailbox-access";
import { changeDirectory, type DirectoryDomain, type DirectoryMailbox } from "#/lib/directory";
import { fieldError } from "#/lib/field-error";

const addressNotes = {
	postmaster: "Mail delivery problems",
	abuse: "Spam and abuse reports",
	dmarc: "Mail authentication summaries",
	hello: "General enquiries",
	support: "Help and account questions",
	billing: "Invoices and payment questions",
	security: "Security reports",
	privacy: "Personal data enquiries",
	legal: "Legal correspondence",
	conduct: "Community conduct reports",
	orders: "Order and delivery enquiries",
	returns: "Return requests",
	noreply: "Automated messages that are not read",
	appointments: "Appointment requests and changes",
	press: "Press and media enquiries",
	careers: "Job applications",
	membership: "Membership questions",
	board: "Board and governance correspondence",
	sponsors: "Sponsorship enquiries",
	admissions: "Admissions questions",
	speakers: "Speaker correspondence",
	tickets: "Ticket and attendee questions",
} as const;

type RoleAddress = keyof typeof addressNotes;
interface MailboxPlan {
	name: string;
	addresses: readonly RoleAddress[];
}

const mailAdmin: MailboxPlan = { name: "Mail admin", addresses: ["postmaster", "abuse"] };
const mailReports: MailboxPlan = {
	name: "Mail admin",
	addresses: ["postmaster", "abuse", "dmarc"],
};

const purposes = [
	{
		id: "personal",
		label: "Just me",
		example: "Deniz, a freelance designer",
		common: true,
		mailboxes: [mailAdmin],
	},
	{
		id: "freelancer",
		label: "Freelancer or consultant",
		example: "Kaya Consulting, two partners",
		common: true,
		mailboxes: [mailAdmin, { name: "Inbox", addresses: ["hello", "billing"] }],
	},
	{
		id: "local-business",
		label: "Local business",
		example: "Northwind Dental, a clinic with a front desk",
		common: true,
		mailboxes: [
			mailAdmin,
			{ name: "Front desk", addresses: ["hello", "appointments"] },
			{ name: "Billing", addresses: ["billing"] },
			{ name: "Privacy", addresses: ["privacy"] },
		],
	},
	{
		id: "shop",
		label: "Online shop",
		example: "Ada's Bakery, ships cakes across Germany",
		common: true,
		mailboxes: [
			mailReports,
			{ name: "Orders", addresses: ["orders", "support"] },
			{ name: "Returns", addresses: ["returns"] },
			{ name: "Billing", addresses: ["billing"] },
			{ name: "Privacy", addresses: ["privacy"] },
			{ name: "Send only", addresses: ["noreply"] },
		],
	},
	{
		id: "software",
		label: "Software product",
		example: "Ledgerly, invoicing for small teams",
		common: true,
		mailboxes: [
			mailReports,
			{ name: "Support", addresses: ["support"] },
			{ name: "Security", addresses: ["security"] },
			{ name: "Privacy and legal", addresses: ["privacy", "legal"] },
			{ name: "Billing", addresses: ["billing"] },
			{ name: "Send only", addresses: ["noreply"] },
		],
	},
	{
		id: "agency",
		label: "Agency",
		example: "Studio Lumen, a 12-person web agency",
		common: false,
		mailboxes: [
			mailAdmin,
			{ name: "New business", addresses: ["hello", "press"] },
			{ name: "Billing", addresses: ["billing"] },
			{ name: "Careers", addresses: ["careers"] },
		],
	},
	{
		id: "open-source",
		label: "Open-source project",
		example: "Weft, a self-hosted wiki",
		common: false,
		mailboxes: [
			mailAdmin,
			{ name: "Security", addresses: ["security"] },
			{ name: "Conduct", addresses: ["conduct"] },
			{ name: "Contact", addresses: ["hello"] },
		],
	},
	{
		id: "nonprofit",
		label: "Non-profit or association",
		example: "Riverside Rowing Club",
		common: false,
		mailboxes: [
			mailAdmin,
			{ name: "Members", addresses: ["hello", "membership"] },
			{ name: "Board", addresses: ["board"] },
			{ name: "Treasurer", addresses: ["billing"] },
			{ name: "Privacy", addresses: ["privacy"] },
		],
	},
	{
		id: "newsletter",
		label: "Newsletter or creator",
		example: "The Thursday Brief, 8,000 readers",
		common: false,
		mailboxes: [
			mailReports,
			{ name: "Readers", addresses: ["hello"] },
			{ name: "Partnerships", addresses: ["sponsors", "press"] },
			{ name: "Send only", addresses: ["noreply"] },
		],
	},
	{
		id: "school",
		label: "School or course",
		example: "CodeBridge Academy, evening courses",
		common: false,
		mailboxes: [
			mailAdmin,
			{ name: "Admissions", addresses: ["admissions"] },
			{ name: "Students", addresses: ["support"] },
			{ name: "Billing", addresses: ["billing"] },
			{ name: "Privacy", addresses: ["privacy"] },
		],
	},
	{
		id: "event",
		label: "Event or conference",
		example: "EdgeConf Berlin 2027",
		common: false,
		mailboxes: [
			mailAdmin,
			{ name: "Attendees", addresses: ["hello", "tickets"] },
			{ name: "Speakers", addresses: ["speakers"] },
			{ name: "Sponsors", addresses: ["sponsors"] },
		],
	},
	{
		id: "automation",
		label: "AI agents send from it",
		example: "outreach.example.com, used only by agents",
		common: true,
		mailboxes: [mailReports, { name: "Send only", addresses: ["noreply"] }],
	},
] as const satisfies readonly {
	id: string;
	label: string;
	example: string;
	common: boolean;
	mailboxes: readonly MailboxPlan[];
}[];

const selectClass =
	"h-9 w-full min-w-0 rounded-md border bg-background px-3 text-base focus-visible:outline-none md:text-sm focus-visible:ring-1 focus-visible:ring-ring";

type PlanDomain = Pick<DirectoryDomain, "id" | "name" | "verifiedAt">;

export function RoleAddressPlan({
	workspace,
	domains,
	mailboxes,
}: {
	workspace: string;
	domains: readonly PlanDomain[];
	mailboxes: readonly DirectoryMailbox[];
}) {
	const headingId = useId();
	const domainId = useId();
	const purposeId = useId();
	const [domainChoice, selectDomain] = useState("");
	const [purposeChoice, selectPurpose] = useState("");
	const [showAllPurposes, setShowAllPurposes] = useState(false);
	const verified = domains.filter(({ verifiedAt }) => verifiedAt !== null);
	const domain = verified.find(({ id }) => id === domainChoice) ?? verified[0];
	if (!domain) return null;
	const purpose = purposes.find(({ id }) => id === purposeChoice);

	return (
		<section aria-labelledby={headingId} className="space-y-4 rounded-lg border p-4">
			<div className="space-y-1">
				<h3 id={headingId} className="text-sm font-semibold">
					Plan role addresses
				</h3>
				<p className="text-sm text-muted-foreground">
					See which addresses suit this domain and which already belong to a mailbox in this
					workspace.
				</p>
			</div>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="min-w-0 space-y-2">
					<Label htmlFor={domainId}>Domain</Label>
					<select
						id={domainId}
						value={domain.id}
						onChange={(event) => selectDomain(event.target.value)}
						className={selectClass}
					>
						{verified.map(({ id, name }) => (
							<option key={id} value={id}>
								{name}
							</option>
						))}
					</select>
				</div>
				<fieldset className="min-w-0 space-y-2 sm:col-span-2">
					<legend className="text-sm font-medium">What is this domain for?</legend>
					<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
						{purposes
							.filter(({ common }) => showAllPurposes || common)
							.map(({ id, label, example }) => (
								<label
									key={id}
									className={`flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm transition-colors ${
										purposeChoice === id
											? "border-primary bg-primary/5 ring-1 ring-primary"
											: "hover:bg-muted/50"
									}`}
								>
									<input
										type="radio"
										name={purposeId}
										value={id}
										checked={purposeChoice === id}
										onChange={() => selectPurpose(id)}
										className="mt-1 size-4 shrink-0 accent-primary"
									/>
									<span className="min-w-0">
										<span className="block font-medium">{label}</span>
										<span className="mt-1 block text-xs text-muted-foreground">{example}</span>
									</span>
								</label>
							))}
					</div>
					<button
						type="button"
						onClick={() => setShowAllPurposes((current) => !current)}
						className="text-sm font-medium text-foreground underline underline-offset-2"
					>
						{showAllPurposes ? "Show fewer purposes" : "Show all purposes"}
					</button>
				</fieldset>
			</div>
			<div aria-live="polite">
				{purpose && (
					<div className="space-y-4">
						<AddressPlan
							workspace={workspace}
							domain={domain}
							groups={purpose.mailboxes}
							mailboxes={mailboxes}
						/>
						<p className="text-sm text-muted-foreground">
							Check any addresses already handled by another provider before adding them here.{" "}
							<Link
								to="/$workspace/settings/mailboxes"
								params={{ workspace }}
								className="font-medium text-foreground underline underline-offset-2"
							>
								Open mailboxes
							</Link>
						</p>
					</div>
				)}
			</div>
		</section>
	);
}

function AddressPlan({
	workspace,
	domain,
	groups,
	mailboxes,
}: {
	workspace: string;
	domain: PlanDomain;
	groups: readonly MailboxPlan[];
	mailboxes: readonly DirectoryMailbox[];
}) {
	const existing = new Map<string, { mailbox: string; expiresAt: number | null }>();
	for (const { name, addresses } of mailboxes) {
		for (const { address, domainProved, expiresAt } of addresses) {
			if (domainProved) existing.set(address.toLowerCase(), { mailbox: name, expiresAt });
		}
	}
	const now = Date.now();
	return (
		<div className="grid gap-3 sm:grid-cols-2">
			{groups.map((group) => (
				<div key={group.name} className="space-y-2 rounded-md border p-3">
					<h4 className="text-sm font-medium">{group.name}</h4>
					<ul className="divide-y">
						{group.addresses.map((local) => {
							const address = `${local}@${domain.name}`;
							const found = existing.get(address.toLowerCase());
							const expired = (found?.expiresAt ?? Infinity) <= now;
							return (
								<li key={address} className="space-y-0.5 py-2 first:pt-0 last:pb-0">
									<p className="break-all text-sm">{address}</p>
									<p className="text-xs text-muted-foreground">{addressNotes[local]}</p>
									{found && (
										<p className="text-xs text-muted-foreground">
											{expired ? "Expired in" : "In"} {found.mailbox}
										</p>
									)}
									{!found && mailboxes.length > 0 && (
										<AddPlannedAddress
											workspace={workspace}
											domain={domain}
											localPart={local}
											mailboxes={mailboxes}
										/>
									)}
								</li>
							);
						})}
					</ul>
				</div>
			))}
		</div>
	);
}

function AddPlannedAddress({
	workspace,
	domain,
	localPart,
	mailboxes,
}: {
	workspace: string;
	domain: PlanDomain;
	localPart: RoleAddress;
	mailboxes: readonly DirectoryMailbox[];
}) {
	const router = useRouter();
	const mailboxField = useId();
	const [open, setOpen] = useState(false);
	const [mailboxId, setMailboxId] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const address = `${localPart}@${domain.name}`;
	const mailbox = mailboxes.find(({ id }) => id === mailboxId);

	function changeOpen(next: boolean) {
		if (pending) return;
		if (next) {
			setMailboxId("");
			setError(null);
		}
		setOpen(next);
	}

	async function add(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (pending || !mailbox?.access) return;
		setPending(true);
		setError(null);
		try {
			const result = await changeDirectory(workspace, {
				action: "add-address",
				domainId: domain.id,
				mailboxId: mailbox.id,
				localPart,
				expiresInDays: null,
			});
			if (result.ok) {
				await router.invalidate();
				setOpen(false);
			} else {
				setError(result.error);
			}
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog open={open} onOpenChange={changeOpen}>
			<DialogTrigger asChild>
				<LiveButton
					size="sm"
					variant="outline"
					type="button"
					aria-label={`Add ${address} to a mailbox`}
					className="mt-1"
				>
					Add to mailbox
				</LiveButton>
			</DialogTrigger>
			<DialogContent className="max-w-sm">
				<DialogHeader>
					<DialogTitle className="wrap-anywhere">Add {address}</DialogTitle>
					<DialogDescription>
						Check whether another provider already handles this address. It will stay on the chosen
						mailbox until you remove it.
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={(event) => void add(event)} className="space-y-4">
					<div className="space-y-2">
						<Label htmlFor={mailboxField}>Mailbox</Label>
						<select
							id={mailboxField}
							{...fieldError(`${mailboxField}-error`, error !== null)}
							className={selectClass}
							value={mailboxId}
							disabled={pending}
							onChange={(event) => {
								setMailboxId(event.target.value);
								setError(null);
							}}
						>
							<option value="">Choose a mailbox</option>
							{mailboxes.map(({ id, name, access, addresses }) => {
								const sameName = mailboxes.some((other) => other.id !== id && other.name === name);
								const detail = addresses.find(({ domainProved }) => domainProved)?.address ?? id;
								return (
									<option key={id} value={id} disabled={!access}>
										{sameName ? `${name} (${detail})` : name}
									</option>
								);
							})}
						</select>
						{mailbox?.access && (
							<p className="text-sm text-muted-foreground">{accessSummary(mailbox.access)}</p>
						)}
					</div>
					{error && (
						<p id={`${mailboxField}-error`} role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter className="gap-2">
						<Button
							variant="outline"
							type="button"
							onClick={() => changeOpen(false)}
							disabled={pending}
						>
							Cancel
						</Button>
						<LiveButton type="submit" disabled={pending || !mailbox?.access}>
							{pending ? "Adding…" : "Add address"}
						</LiveButton>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
