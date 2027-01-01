import { type ExternalToast, toast } from "sonner";

/**
 * Says what went wrong where no field is to blame. Kept longer than the four seconds of other
 * notices, which are too short to find it, read it and act on it, and closed by hand before that.
 */
export const toastError = (title: string, more?: ExternalToast) =>
	toast.error(title, { duration: 20_000, closeButton: true, ...more });
