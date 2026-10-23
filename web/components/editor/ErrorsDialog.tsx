"use client";

import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";

/** Readable list of problems that stop a job from being sent. */
export function ErrorsDialog({ errors, onClose }: { errors: string[]; onClose(): void }) {
  return (
    <Dialog
      open={errors.length > 0}
      title="Let's fix a few things first"
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          OK
        </Button>
      }
    >
      <ul className="space-y-2">
        {errors.map((e) => (
          <li key={e} className="flex gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-900">
            <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
            {e}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
