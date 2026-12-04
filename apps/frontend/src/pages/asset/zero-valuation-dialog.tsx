import { today } from "@internationalized/date";
import { parseLocalDate } from "@/lib/utils";
import type { Quote } from "@/lib/types";
import {
  Button,
  DatePickerInput,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
} from "@wealthfolio/ui";
import { format } from "date-fns";
import { useState } from "react";
import { useTranslation } from "react-i18next";

export const ZERO_VALUATION_PREFIX = "[zero-valuation] ";

export function zeroValuationReason(notes?: string | null): string | undefined {
  return notes?.startsWith(ZERO_VALUATION_PREFIX)
    ? notes.slice(ZERO_VALUATION_PREFIX.length).trim() || undefined
    : undefined;
}

export function ZeroValuationDialog({
  assetId,
  currency,
  disabled,
  onSave,
}: {
  assetId: string;
  currency: string;
  disabled?: boolean;
  onSave: (quote: Quote) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(() => parseLocalDate(new Date().toISOString()));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving || !reason.trim() || reason.trim().length > 1024) return;
    setSaving(true);
    try {
      await onSave({
        id: "",
        assetId,
        currency,
        dataSource: "MANUAL",
        timestamp: `${format(date, "yyyy-MM-dd")}T00:00:00Z`,
        createdAt: new Date().toISOString(),
        open: 0,
        high: 0,
        low: 0,
        close: 0,
        adjclose: 0,
        volume: 0,
        notes: ZERO_VALUATION_PREFIX + reason.trim(),
      });
      setOpen(false);
      setReason("");
    } catch {
      // The shared mutation reports the error. Keep the form for correction.
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(value) => !saving && setOpen(value)}>
      <DialogTrigger render={<Button size="sm" variant="outline" disabled={disabled} />}>
        {t("asset:zeroValuation.title")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("asset:zeroValuation.title")}</DialogTitle>
          <DialogDescription>{t("asset:zeroValuation.description")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Label>{t("asset:quoteGrid.date")}</Label>
          <DatePickerInput
            maxValue={today("UTC")}
            value={date}
            disabled={saving}
            onChange={(value) => value && setDate(value)}
          />
          <Label htmlFor="zero-valuation-reason">{t("asset:zeroValuation.reason")}</Label>
          <Input
            id="zero-valuation-reason"
            value={reason}
            maxLength={1024}
            disabled={saving}
            onChange={(event) => setReason(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => setOpen(false)}>
            {t("common:cancel")}
          </Button>
          <Button disabled={saving || !reason.trim()} onClick={() => void save()}>
            {t("common:save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
