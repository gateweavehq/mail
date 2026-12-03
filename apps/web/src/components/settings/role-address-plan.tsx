import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Label } from "#/components/ui/label";
import type { DirectoryDomain, DirectoryMailbox } from "#/lib/directory";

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
	{ id: "personal", label: "Personal", mailboxes: [mailAdmin] },
	{
		id: "business",
		label: "Small business",
		mailboxes: [
			mailAdmin,
			{ name: "Contact", addresses: ["hello", "support"] },
			{ name: "Billing", addresses: ["billing"] },
		],
	},
	{
		id: "software",
		label: "Software product",
		mailboxes: [
			mailReports,
			{ name: "Support", addresses: ["support"] },
			{ name: "Security", addresses: ["security"] },
			{ name: "Privacy and legal", addresses: ["privacy", "legal"] },
		],
	},
	{
		id: "open-source",
		label: "Open-source project",
		mailboxes: [
			mailAdmin,
			{ name: "Community", addresses: ["hello", "conduct"] },
			{ name: "Security", addresses: ["security"] },
		],
	},
	{
		id: "shop",
		label: "Online shop",
		mailboxes: [
			mailReports,
			{ name: "Orders", addresses: ["orders", "returns"] },
			{ name: "Contact", addresses: ["hello", "support"] },
		],
	},
	{ id: "automation", label: "Automated sending", mailboxes: [mailReports] },
] as const satisfies readonly {
	id: string;
	label: string;
	mailboxes: readonly MailboxPlan[];
}[];

const selectClass =
	"h-9 w-full min-w-0 rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export function RoleAddressPlan({
	workspace,
	domains,
	mailboxes,
}: {
	workspace: string;
	domains: readonly Pick<DirectoryDomain, "id" | "name" | "verifiedAt">[];
	mailboxes: readonly Pick<DirectoryMailbox, "name" | "addresses">[];
}) {
	const headingId = useId();
	const domainId = useId();
	const purposeId = useId();
	const [domainChoice, selectDomain] = useState("");
	const [purposeChoice, selectPurpose] = useState("");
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
				<div className="min-w-0 space-y-2">
					<Label htmlFor={purposeId}>What is this domain for?</Label>
					<select
						id={purposeId}
						value={purposeChoice}
						onChange={(event) => selectPurpose(event.target.value)}
						className={selectClass}
					>
						<option value="">Choose a purpose</option>
						{purposes.map(({ id, label }) => (
							<option key={id} value={id}>
								{label}
							</option>
						))}
					</select>
				</div>
			</div>
			<div aria-live="polite">
				{purpose && (
					<div className="space-y-4">
						<AddressPlan domain={domain.name} groups={purpose.mailboxes} mailboxes={mailboxes} />
						<p className="text-sm text-muted-foreground">
							Check any addresses already handled by another provider before adding them here.{" "}
							<Link
								to="/$workspace"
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
	domain,
	groups,
	mailboxes,
}: {
	domain: string;
	groups: readonly MailboxPlan[];
	mailboxes: readonly Pick<DirectoryMailbox, "name" | "addresses">[];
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
							const address = `${local}@${domain}`;
							const found = existing.get(address.toLowerCase());
							const expired = (found?.expiresAt ?? Infinity) <= now;
							return (
								<li key={local} className="space-y-0.5 py-2 first:pt-0 last:pb-0">
									<p className="break-all text-sm">{address}</p>
									<p className="text-xs text-muted-foreground">{addressNotes[local]}</p>
									{found && (
										<p className="text-xs text-muted-foreground">
											{expired ? "Expired in" : "In"} {found.mailbox}
										</p>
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
