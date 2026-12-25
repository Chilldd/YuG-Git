import { setLocale } from "nsh/i18n";
import { mount } from "nsh";
import { Shell } from "../src/app/Shell";
import { mockService } from "../src/services/mock/service";
import { installTheme } from "../src/design/theme";
setLocale("zh-CN");
installTheme();
mount(() => <Shell service={mockService()} />);
