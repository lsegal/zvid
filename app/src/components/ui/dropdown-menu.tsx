import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import * as React from "react";
import { useShellKind } from "../../hooks/useShellKind.ts";
import { isPhoneShell } from "../../mobile/shell-kind.ts";
import {
  PhoneMenuCheckboxItem,
  PhoneMenuContent,
  PhoneMenuContext,
  PhoneMenuGroup,
  PhoneMenuItem,
  PhoneMenuItemIndicator,
  PhoneMenuLabel,
  PhoneMenuSeparator,
  PhoneMenuSub,
  PhoneMenuSubContent,
  PhoneMenuSubTrigger,
  usePhoneMenu,
  usePhoneMenuState,
} from "./phone-dropdown-menu.tsx";

function cn(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ");
}

type Props<T extends React.ElementType> = React.ComponentPropsWithoutRef<T>;

// On a phone every dropdown menu opens as a bottom sheet instead
// (phone-dropdown-menu.tsx); each part below picks its phone or Radix form.
function DropdownMenu(props: Props<typeof DropdownMenuPrimitive.Root>) {
  if (!isPhoneShell(useShellKind())) {
    return <DropdownMenuPrimitive.Root {...props} />;
  }
  return <PhoneDropdownMenu {...props} />;
}

function PhoneDropdownMenu(props: Props<typeof DropdownMenuPrimitive.Root>) {
  const menu = usePhoneMenuState(props);
  return (
    <PhoneMenuContext.Provider value={menu}>
      <DropdownMenuPrimitive.Root
        {...props}
        modal={false}
        onOpenChange={menu.setOpen}
        open={menu.open}
      />
    </PhoneMenuContext.Provider>
  );
}

// Each part renders its phone form inside a phone menu, and Radix's
// otherwise.
function phoneOr<P extends object>(
  Phone: React.ComponentType<P>,
  Desktop: React.ComponentType<P>,
) {
  return function DropdownMenuPart(props: P) {
    return usePhoneMenu() ? <Phone {...props} /> : <Desktop {...props} />;
  };
}

const DropdownMenuTrigger = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Trigger>,
  Props<typeof DropdownMenuPrimitive.Trigger>
>((props, ref) => {
  const phone = usePhoneMenu();
  return (
    <DropdownMenuPrimitive.Trigger
      {...props}
      ref={(node) => {
        if (phone) {
          phone.triggerRef.current = node;
        }
        if (typeof ref === "function") {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      }}
    />
  );
});
DropdownMenuTrigger.displayName = DropdownMenuPrimitive.Trigger.displayName;

const DropdownMenuPortal = DropdownMenuPrimitive.Portal;
const DropdownMenuItem = phoneOr<Props<typeof DropdownMenuPrimitive.Item>>(
  PhoneMenuItem,
  DropdownMenuPrimitive.Item,
);
const DropdownMenuCheckboxItem = phoneOr<
  Props<typeof DropdownMenuPrimitive.CheckboxItem>
>(PhoneMenuCheckboxItem, DropdownMenuPrimitive.CheckboxItem);
const DropdownMenuItemIndicator = phoneOr<
  Props<typeof DropdownMenuPrimitive.ItemIndicator>
>(PhoneMenuItemIndicator, DropdownMenuPrimitive.ItemIndicator);
const DropdownMenuSeparator = phoneOr<
  Props<typeof DropdownMenuPrimitive.Separator>
>(PhoneMenuSeparator, DropdownMenuPrimitive.Separator);
const DropdownMenuGroup = phoneOr<Props<typeof DropdownMenuPrimitive.Group>>(
  PhoneMenuGroup,
  DropdownMenuPrimitive.Group,
);
const DropdownMenuLabel = phoneOr<Props<typeof DropdownMenuPrimitive.Label>>(
  PhoneMenuLabel,
  DropdownMenuPrimitive.Label,
);
const DropdownMenuSub = phoneOr<Props<typeof DropdownMenuPrimitive.Sub>>(
  PhoneMenuSub,
  DropdownMenuPrimitive.Sub,
);
const DropdownMenuSubTrigger = phoneOr<
  Props<typeof DropdownMenuPrimitive.SubTrigger>
>(PhoneMenuSubTrigger, DropdownMenuPrimitive.SubTrigger);

function DropdownMenuShortcut({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={cn("dropdown-menu-shortcut", className)} {...props} />
  );
}

type PanelProps = { className?: string; sideOffset?: number };

// A menu panel: the phone's sheet inside a phone menu, and otherwise Radix's
// panel, portaled with the dropdown's styling and offset from its trigger.
function menuPanel<P extends PanelProps, E>(
  Phone: React.ComponentType<Omit<P, keyof PanelProps>>,
  Panel: React.ComponentType<P & React.RefAttributes<E>>,
  defaultSideOffset: number,
) {
  const MenuPanel = React.forwardRef<E, P>(
    ({ className, sideOffset = defaultSideOffset, ...props }, ref) => {
      const rest = props as Omit<P, keyof PanelProps>;
      if (usePhoneMenu()) {
        return <Phone {...rest} />;
      }
      const panelProps = {
        ...rest,
        ref,
        sideOffset,
        className: cn("dropdown-menu-content", className),
      } as P & React.RefAttributes<E>;
      return (
        <DropdownMenuPortal>
          <Panel {...panelProps} />
        </DropdownMenuPortal>
      );
    },
  );
  MenuPanel.displayName = (Panel as { displayName?: string }).displayName;
  return MenuPanel;
}

const DropdownMenuContent = menuPanel<
  Props<typeof DropdownMenuPrimitive.Content>,
  React.ElementRef<typeof DropdownMenuPrimitive.Content>
>(PhoneMenuContent, DropdownMenuPrimitive.Content, 10);

// Submenus share the dropdown's panel styling and open beside their trigger.
const DropdownMenuSubContent = menuPanel<
  Props<typeof DropdownMenuPrimitive.SubContent>,
  React.ElementRef<typeof DropdownMenuPrimitive.SubContent>
>(PhoneMenuSubContent, DropdownMenuPrimitive.SubContent, 6);

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuItemIndicator,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};
