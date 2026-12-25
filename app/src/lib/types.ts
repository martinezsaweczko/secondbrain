export interface CurrentUser {
	id: number;
	email: string;
	name: string;
	role: 'user' | 'admin';
	status: 'pending' | 'approved' | 'blocked';
}
