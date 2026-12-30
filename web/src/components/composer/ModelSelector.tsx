import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface ModelSelectorProps {
  selectedModel: string | null;
  modelOptions: string[];
  modelsLoaded: boolean;
  switchingModel: boolean;
  onChange: (model: string) => void;
}

export function ModelSelector({
  selectedModel,
  modelOptions,
  modelsLoaded,
  switchingModel,
  onChange,
}: ModelSelectorProps) {
  const disabled = selectedModel === null || switchingModel;
  const label =
    selectedModel ?? (modelsLoaded ? "No models available" : "Loading models…");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex h-7 max-w-[260px] items-center gap-1 rounded-[7px] bg-transparent px-[9px] text-[12.5px] leading-[1.4] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground data-[state=open]:bg-hover data-[state=open]:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
          disabled={disabled}
          aria-label="Model"
          title="Model"
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="top"
        sideOffset={10}
        className="max-h-[320px] w-[260px] max-w-[calc(100vw-2rem)] rounded-[10px] border-border bg-background p-1.5 shadow-[0_8px_28px_rgba(0,0,0,0.12),0_1px_3px_rgba(0,0,0,0.06)]"
      >
        {selectedModel === null ? (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">{label}</div>
        ) : (
          <DropdownMenuRadioGroup
            value={selectedModel}
            onValueChange={(value) => onChange(value)}
          >
            {modelOptions.map((model) => (
              <DropdownMenuRadioItem
                key={model}
                value={model}
                className="cursor-pointer rounded-[7px] py-1.5 pr-2 pl-8 text-[12.5px] focus:bg-hover focus:text-foreground"
              >
                {model}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
